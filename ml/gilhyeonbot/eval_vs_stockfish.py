"""길현봇 단계별 실력 측정 — Stockfish(UCI_Elo 제한) 상대 대국 (plan.md §17).

    python eval_vs_stockfish.py --config L1 --sf-elo 1320 --games 40
    python eval_vs_stockfish.py --grid            # 미리 정한 설정 묶음 전부

봇 쪽은 사이트와 같다: public/models/gilhyeonbot/v1/model.onnx(int8) + policy.json의 온도·최소 확률 컷 + 단계 Elo.
옵션으로 온도 덮어쓰기, 퀸 헌납 필터(analyze_strength.queen_hung)를 켤 수 있다.
Stockfish 경로: data/stockfish/stockfish/stockfish-windows-x86-64-avx2.exe (측정 도구, 배포하지 않음, GPL).
추정 Elo = SF Elo + 400·log10(s/(1−s)) — Stockfish UCI_Elo 척도(CCRL 기준)이지 chess.com 레이팅과 같지 않다.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from concurrent.futures import ThreadPoolExecutor

import chess
import chess.engine
import numpy as np
import onnxruntime as ort

from analyze_strength import material, queen_hung
from common import DATA, Maia3
from export import PUBLIC

SF_PATH = DATA / "stockfish" / "stockfish" / "stockfish-windows-x86-64-avx2.exe"
MAX_PLIES = 240

# 이름 → (Elo, 온도 덮어쓰기 or None, 퀸 필터)
CONFIGS = {
    "L1": (900, None, False),
    "L1+qf": (900, None, True),
    "L2": (1500, None, False),
    "L2+qf": (1500, None, True),
    "L3": (2200, None, False),
    "L3+qf": (2200, None, True),
    "L3 T0.5": (2200, 0.5, False),
    "L3 T0.5+qf": (2200, 0.5, True),
    "L3 T0.25+qf": (2200, 0.25, True),
    "L3 argmax+qf": (2200, 0.0, True),
}


class Bot:
    def __init__(self, m: Maia3, policy: dict):
        self.m = m
        self.policy = policy
        self.sess = ort.InferenceSession(str(PUBLIC / "model.onnx"), providers=["CPUExecutionProvider"])

    def choose(self, hists: list[list[chess.Board]], elo: int, temp: float | None, qfilter: bool, rng) -> list[str]:
        x = np.stack([self.m.encode(h[-8:], real_history=True).numpy().astype(np.float32) for h in hists])
        e = np.full((len(hists),), elo, dtype=np.int64)
        logits = self.sess.run(["logits"], {"tokens": x, "self_elo": e, "oppo_elo": e})[0]
        t = self.policy["temperature"] if temp is None else temp
        out = []
        for i, h in enumerate(hists):
            b = h[-1]
            legal = self.m.legal(b)
            lg = np.array([logits[i, j] for _, j in legal], dtype=np.float64)
            if t <= 0:
                q = np.zeros(len(lg))
                q[lg.argmax()] = 1.0
            else:
                z = np.exp(lg / t - (lg / t).max())
                q = z / z.sum()
                mp = self.policy["minProb"]
                keep = (q >= mp) | (np.arange(len(q)) == q.argmax())
                q = np.where(keep, q, 0.0)
                q = q / q.sum()
            if qfilter:
                hang = np.array([_hangs(b, u) for u, _ in legal])
                if not hang.all():
                    if t <= 0 and hang[q.argmax()]:
                        lg2 = np.where(hang, -np.inf, lg)
                        q = np.zeros(len(lg))
                        q[lg2.argmax()] = 1.0
                    else:
                        q = np.where(hang, 0.0, q)
                        if q.sum() <= 0:  # 최소 확률 컷과 겹쳐 남는 수가 없으면: 헌납 아닌 수 중 최선
                            q = np.zeros(len(lg))
                            q[np.where(hang, -np.inf, lg).argmax()] = 1.0
                        q = q / q.sum()
            out.append(legal[int(rng.choice(len(q), p=q))][0])
        return out


def _hangs(b: chess.Board, uci: str) -> bool:
    mv = chess.Move.from_uci(uci)
    a = b.copy(stack=False)
    a.push(mv)
    return queen_hung(a, b.turn, mv, b)


def play(bot: Bot, cfg: tuple, sf_elo: int, n_games: int, seed: int = 0, movetime: float = 0.05, workers: int = 4) -> dict:
    elo, temp, qf = cfg
    rng = np.random.default_rng(seed)
    games = [{"board": chess.Board(), "hist": [chess.Board()], "bot_white": g % 2 == 0, "hang": 0, "bot_moves": 0} for g in range(n_games)]
    engines = [chess.engine.SimpleEngine.popen_uci(str(SF_PATH)) for _ in range(workers)]
    for en in engines:
        en.configure({"UCI_LimitStrength": True, "UCI_Elo": sf_elo, "Threads": 1, "Hash": 16})
    try:
        with ThreadPoolExecutor(workers) as pool:
            for _ply in range(MAX_PLIES):
                active = [g for g in games if not g["board"].is_game_over(claim_draw=True)]
                if not active:
                    break
                bot_turn = [g for g in active if (g["board"].turn == chess.WHITE) == g["bot_white"]]
                sf_turn = [g for g in active if g not in bot_turn]
                if bot_turn:
                    for g, u in zip(bot_turn, bot.choose([g["hist"] for g in bot_turn], elo, temp, qf, rng)):
                        b = g["board"]
                        before = b.copy(stack=False)
                        mv = chess.Move.from_uci(u)
                        b.push(mv)
                        g["bot_moves"] += 1
                        g["hang"] += queen_hung(b, before.turn, mv, before)
                        g["hist"].append(b.copy(stack=False))
                if sf_turn:
                    def sf_move(args):
                        k, g = args
                        return engines[k % workers].play(g["board"], chess.engine.Limit(time=movetime)).move

                    # 엔진 하나를 두 스레드가 동시에 쓰지 않도록 워커 수만큼 묶어서 돈다
                    for i in range(0, len(sf_turn), workers):
                        chunk = list(enumerate(sf_turn[i : i + workers]))
                        for (_, g), mv in zip(chunk, pool.map(sf_move, chunk)):
                            g["board"].push(mv)
                            g["hist"].append(g["board"].copy(stack=False))
    finally:
        for en in engines:
            en.quit()

    score = 0.0
    w = d = l = 0
    for g in games:
        b = g["board"]
        bot = chess.WHITE if g["bot_white"] else chess.BLACK
        if b.is_checkmate():
            s = 1.0 if b.turn != bot else 0.0
        elif b.is_game_over(claim_draw=True):
            s = 0.5
        else:
            diff = material(b, bot) - material(b, not bot)
            s = 1.0 if diff >= 3 else 0.0 if diff <= -3 else 0.5
        score += s
        w += s == 1.0
        d += s == 0.5
        l += s == 0.0
    s = score / n_games
    sc = min(max(s, 0.5 / n_games), 1 - 0.5 / n_games)
    bm = sum(g["bot_moves"] for g in games)
    return {
        "sf_elo": sf_elo,
        "games": n_games,
        "wdl": [w, d, l],
        "score": round(s, 3),
        "est_elo": round(sf_elo + 400 * math.log10(sc / (1 - sc))),
        "queen_hangs_per_game": round(sum(g["hang"] for g in games) / n_games, 2),
        "queen_hang_per_100_moves": round(100 * sum(g["hang"] for g in games) / max(bm, 1), 2),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", choices=list(CONFIGS))
    ap.add_argument("--sf-elo", type=int, default=1320)
    ap.add_argument("--games", type=int, default=40)
    ap.add_argument("--grid", action="store_true")
    args = ap.parse_args()

    policy = json.loads((PUBLIC / "policy.json").read_text(encoding="utf-8"))
    bot = Bot(Maia3("maia3-5m"), policy)
    plan = (
        [(c, 1320) for c in CONFIGS] + [(c, 1700) for c in ("L3", "L3 T0.5+qf", "L3 T0.25+qf", "L3 argmax+qf")]
        if args.grid
        else [(args.config, args.sf_elo)]
    )
    out_path = DATA / "sf_results.json"
    results = json.loads(out_path.read_text(encoding="utf-8")) if out_path.exists() else {}
    t0 = time.time()
    for name, sf in plan:
        r = play(bot, CONFIGS[name], sf, args.games)
        results[f"{name} vs SF{sf}"] = r
        out_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"{name:14s} vs SF{sf}: {r}  ({time.time() - t0:.0f}s)", flush=True)


if __name__ == "__main__":
    main()
