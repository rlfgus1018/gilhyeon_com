"""원본 아카이브를 학습용 데이터셋으로 바꾼다 (plan.md §16 C1).

    python parse.py [--user kaion1018]

입력  data/raw/*.json
출력  data/games.jsonl      게임 단위(수순 전체, split 포함)
      data/positions.jsonl  내 차례 국면 단위(FEN, 내가 둔 수, 시간)
      data/summary.json     요약 통계

- 표준 체스(rules == "chess")만 쓴다. 레이팅 반영 여부·시간 제한은 가리지 않는다.
- 분할은 게임 단위·종료 시각순: 앞 70% train, 다음 15% val, 마지막 15% test.
  국면 단위로 나누면 같은 게임이 양쪽에 섞여 점수가 부풀려진다.
- 상대 아이디는 저장하지 않는다(학습에 필요 없음).
"""

from __future__ import annotations

import argparse
import io
import json
import statistics
from collections import Counter
from pathlib import Path

import chess
import chess.pgn

ROOT = Path(__file__).parent
RAW_DIR = ROOT / "data" / "raw"
OUT_DIR = ROOT / "data"

DRAW_CODES = {
    "agreed",
    "repetition",
    "stalemate",
    "insufficient",
    "50move",
    "timevsinsufficient",
}
SPLITS = (("train", 0.70), ("val", 0.15), ("test", 0.15))


def position_key(board: chess.Board) -> str:
    """수 카운터를 뺀 FEN(기물·차례·캐슬링·앙파상) — 오프닝 북 키와 같다."""
    return " ".join(board.fen().split()[:4])


def parse_time_control(tc: str) -> tuple[float | None, float]:
    """'600' / '600+5' → (기본 시간, 증가분). 데일리('1/86400')는 (None, 0)."""
    if "/" in tc:
        return None, 0.0
    base, _, inc = tc.partition("+")
    return float(base), float(inc or 0)


def my_result(code: str) -> str:
    if code == "win":
        return "win"
    if code in DRAW_CODES:
        return "draw"
    return "loss"


def parse_game(raw: dict, user: str) -> tuple[dict, list[dict]] | None:
    white = raw["white"]["username"].lower() == user
    me, opp = (raw["white"], raw["black"]) if white else (raw["black"], raw["white"])
    color = chess.WHITE if white else chess.BLACK

    game = chess.pgn.read_game(io.StringIO(raw["pgn"]))
    if game is None:
        return None
    base, inc = parse_time_control(raw.get("time_control", ""))
    game_id = raw["url"].rstrip("/").split("/")[-1]

    board = game.board()
    if board.fen() != chess.STARTING_FEN:
        return None  # 시작 국면이 다른 게임은 표준 체스로 보지 않는다

    positions: list[dict] = []
    moves_uci: list[str] = []
    last_clock = {chess.WHITE: base, chess.BLACK: base}
    for ply, node in enumerate(game.mainline()):
        move = node.move
        clock_after = node.clock()  # 이 수를 둔 뒤 남은 시간(초)
        mover = board.turn
        if mover == color:
            before = last_clock[mover]
            spent = None
            if before is not None and clock_after is not None:
                spent = round(max(0.0, before + inc - clock_after), 1)
            positions.append(
                {
                    "game_id": game_id,
                    "ply": ply,
                    "fen": board.fen(),
                    "key": position_key(board),
                    "move": move.uci(),
                    "san": board.san(move),
                    "clock_before": before,
                    "time_spent": spent,
                }
            )
        if clock_after is not None:
            last_clock[mover] = clock_after
        moves_uci.append(move.uci())
        board.push(move)

    meta = {
        "game_id": game_id,
        "end_time": raw["end_time"],
        "color": "white" if white else "black",
        "time_class": raw["time_class"],
        "time_control": raw.get("time_control"),
        "rated": raw.get("rated", False),
        "my_rating": me.get("rating"),
        "opp_rating": opp.get("rating"),
        "result": my_result(me["result"]),
        "result_reason": me["result"] if me["result"] != "win" else opp["result"],
        "eco_url": raw.get("eco"),
        "moves": moves_uci,
        "n_plies": len(moves_uci),
    }
    return meta, positions


def assign_splits(games: list[dict]) -> None:
    games.sort(key=lambda g: g["end_time"])
    n = len(games)
    bounds, acc = [], 0.0
    for name, ratio in SPLITS:
        acc += ratio
        bounds.append((name, round(n * acc)))
    i = 0
    for name, end in bounds:
        while i < end:
            games[i]["split"] = name
            i += 1


def opening_name(eco_url: str | None) -> str:
    if not eco_url:
        return "?"
    slug = eco_url.rstrip("/").split("/")[-1]
    # 'Italian-Game-Two-Knights-Defense-4.d3' → 앞 3단어만 묶어 대분류
    return "-".join(slug.split("-")[:3])


def summarize(games: list[dict], positions: list[dict]) -> dict:
    by_split = {
        name: {
            "games": sum(g["split"] == name for g in games),
            "positions": sum(p["split"] == name for p in positions),
        }
        for name, _ in SPLITS
    }

    first_moves = Counter(
        p["san"] for p in positions if p["ply"] == 0
    ).most_common(5)
    vs_e4 = Counter(
        p["san"]
        for p in positions
        if p["ply"] == 1 and games_by_id[p["game_id"]]["moves"][0] == "e2e4"
    ).most_common(5)
    openings = {
        color: Counter(
            opening_name(g["eco_url"]) for g in games if g["color"] == color
        ).most_common(8)
        for color in ("white", "black")
    }

    # 내 수 번호(1부터) 구간별 소요 시간 중앙값
    buckets = {"1-10": (1, 10), "11-20": (11, 20), "21-40": (21, 40), "41+": (41, 10**9)}
    time_use = {}
    for label, (lo, hi) in buckets.items():
        xs = [
            p["time_spent"]
            for p in positions
            if p["time_spent"] is not None
            and games_by_id[p["game_id"]]["time_class"] == "rapid"
            and lo <= p["ply"] // 2 + 1 <= hi
        ]
        time_use[label] = {
            "n": len(xs),
            "median_s": round(statistics.median(xs), 1) if xs else None,
            "p90_s": round(statistics.quantiles(xs, n=10)[-1], 1) if len(xs) >= 10 else None,
        }

    # 오프닝 북 커버리지: test 국면 중 train+val에 같은 국면이 2회 이상 나온 비율
    seen = Counter(p["key"] for p in positions if p["split"] != "test")
    test = [p for p in positions if p["split"] == "test"]
    covered = [p for p in test if seen[p["key"]] >= 2]

    return {
        "games": len(games),
        "positions": len(positions),
        "by_split": by_split,
        "split_dates": {
            name: [
                min(g["end_time"] for g in games if g["split"] == name),
                max(g["end_time"] for g in games if g["split"] == name),
            ]
            for name, _ in SPLITS
            if any(g["split"] == name for g in games)
        },
        "color": Counter(g["color"] for g in games),
        "time_class": Counter(g["time_class"] for g in games),
        "rated": Counter("rated" if g["rated"] else "unrated" for g in games),
        "result": Counter(g["result"] for g in games),
        "result_reason": Counter(g["result_reason"] for g in games).most_common(),
        "first_move_as_white": first_moves,
        "reply_to_e4_as_black": vs_e4,
        "openings": openings,
        "rapid_time_spent_by_move_number": time_use,
        "book_coverage_test": {
            "test_positions": len(test),
            "seen_2plus_in_train_val": len(covered),
            "ratio": round(len(covered) / len(test), 3) if test else None,
            "max_ply_covered": max((p["ply"] for p in covered), default=None),
        },
        "missing_clock_positions": sum(p["time_spent"] is None for p in positions),
    }


games_by_id: dict[str, dict] = {}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--user", default="kaion1018")
    args = ap.parse_args()
    user = args.user.lower()

    raw_files = sorted(RAW_DIR.glob("*.json"))
    if not raw_files:
        raise SystemExit("data/raw 가 비어 있습니다. 먼저 fetch.py 를 실행하세요.")

    games: list[dict] = []
    positions_by_game: dict[str, list[dict]] = {}
    skipped = Counter()
    for f in raw_files:
        for raw in json.loads(f.read_text(encoding="utf-8")).get("games", []):
            if raw.get("rules") != "chess":
                skipped[f"rules={raw.get('rules')}"] += 1
                continue
            parsed = parse_game(raw, user)
            if parsed is None:
                skipped["parse_failed_or_custom_start"] += 1
                continue
            meta, pos = parsed
            if meta["game_id"] in positions_by_game:
                skipped["duplicate"] += 1
                continue
            games.append(meta)
            positions_by_game[meta["game_id"]] = pos

    assign_splits(games)
    games_by_id.update({g["game_id"]: g for g in games})
    positions: list[dict] = []
    for g in games:
        for p in positions_by_game[g["game_id"]]:
            p["split"] = g["split"]
            p["color"] = g["color"]
            p["my_rating"] = g["my_rating"]
            p["opp_rating"] = g["opp_rating"]
            p["time_class"] = g["time_class"]
            positions.append(p)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with (OUT_DIR / "games.jsonl").open("w", encoding="utf-8") as fp:
        for g in games:
            fp.write(json.dumps(g, ensure_ascii=False) + "\n")
    with (OUT_DIR / "positions.jsonl").open("w", encoding="utf-8") as fp:
        for p in positions:
            fp.write(json.dumps(p, ensure_ascii=False) + "\n")

    summary = summarize(games, positions)
    summary["skipped"] = dict(skipped)
    (OUT_DIR / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
