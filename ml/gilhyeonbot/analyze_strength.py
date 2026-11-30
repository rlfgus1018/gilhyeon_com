"""길현봇 실력·퀸 헌납 진단 (C7 계획용 조사).

    python analyze_strength.py [--games 40]

1) 내 실제 수 vs 모델: 수를 둔 직후 내 퀸이 공짜로 잡히는 상태가 되는 비율
2) 대국 시뮬레이션: 여러 봇 설정 × 상대(원본 Maia-3, 지정 Elo) → 점수·퀸 헌납 빈도
"퀸 헌납" = 수를 둔 뒤 상대가 합법적으로 내 퀸을 잡을 수 있고,
  (a) 퀸보다 싼 기물로 잡거나 (b) 퀸이 방어되지 않은 경우. 단, 방금 상대 퀸을 잡은 수(교환)는 제외.
"""

from __future__ import annotations

import argparse
import copy
import json
import random
import time

import chess
import torch

from common import DATA, Maia3, history_boards, load_games, load_positions

VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}


def queen_hung(board_after: chess.Board, mover: chess.Color, move: chess.Move, board_before: chess.Board) -> bool:
    captured = board_before.piece_at(move.to_square)
    if captured and captured.piece_type == chess.QUEEN:
        return False  # 퀸 교환
    for sq in board_after.pieces(chess.QUEEN, mover):
        attackers = [
            m.from_square
            for m in board_after.legal_moves
            if m.to_square == sq
        ]
        if not attackers:
            continue
        cheapest = min(VALUE[board_after.piece_at(a).piece_type] for a in attackers)
        defended = board_after.is_attacked_by(mover, sq)
        if cheapest < 9 or not defended:
            return True
    return False


def material(board: chess.Board, color: chess.Color) -> int:
    return sum(VALUE[p.piece_type] for p in board.piece_map().values() if p.color == color and p.piece_type != chess.KING)


@torch.no_grad()
def policy(model, m: Maia3, boards_list, elo, temp=1.0, min_p=0.002, filter_hang=False, rng=None, argmax=False):
    """여러 국면을 한 번에: 각 국면의 (선택 수, 분포)"""
    toks = torch.stack([m.encode(bs, real_history=True) for bs in boards_list])
    e = torch.full((len(boards_list),), elo, dtype=torch.long)
    logits, _, _ = model(toks, e, e)
    out = []
    for i, bs in enumerate(boards_list):
        b = bs[-1]
        legal = m.legal(b)
        lg = torch.tensor([logits[i, j].item() for _, j in legal]) / temp
        p = torch.softmax(lg, -1)
        if min_p > 0:
            keep = (p >= min_p) | (torch.arange(len(p)) == p.argmax())
            p = torch.where(keep, p, torch.zeros_like(p))
            p = p / p.sum()
        if filter_hang:
            hang = []
            for u, _ in legal:
                mv = chess.Move.from_uci(u)
                after = b.copy(stack=False)
                after.push(mv)
                hang.append(queen_hung(after, b.turn, mv, b))
            hang = torch.tensor(hang)
            if not hang.all():
                p = torch.where(hang, torch.zeros_like(p), p)
                p = p / p.sum()
        idx = int(p.argmax()) if argmax else int(torch.multinomial(p, 1, generator=rng))
        out.append((legal[idx][0], {u: float(q) for (u, _), q in zip(legal, p)}))
    return out


def real_moves_check(model, m, games, positions):
    """내 실제 수와 모델(샘플링 분포·argmax)의 퀸 헌납 비율 — 같은 국면 기준."""
    real = exp = am = 0
    n = 0
    for i in range(0, len(positions), 256):
        chunk = positions[i : i + 256]
        bl = [history_boards(games[p["game_id"]]["moves"], p["ply"], 8) for p in chunk]
        res = policy(model, m, bl, 900, rng=torch.Generator().manual_seed(0))
        for p, bs, (_, dist) in zip(chunk, bl, res):
            b = bs[-1]

            def hung(u):
                mv = chess.Move.from_uci(u)
                a = b.copy(stack=False)
                a.push(mv)
                return queen_hung(a, b.turn, mv, b)

            if not any(b.pieces(chess.QUEEN, b.turn)):
                continue
            n += 1
            real += hung(p["move"])
            exp += sum(q for u, q in dist.items() if q > 0 and hung(u))
            am += hung(max(dist, key=dist.get))
    return {"positions_with_queen": n, "real_rate": round(real / n, 4), "model_sampled_rate": round(exp / n, 4), "model_argmax_rate": round(am / n, 4)}


def play_match(bot_model, bot_cfg, opp_model, opp_elo, m, n_games, seed=0):
    rng = torch.Generator().manual_seed(seed)
    games = [{"board": chess.Board(), "hist": [chess.Board()], "bot_white": g % 2 == 0, "hang": 0, "bot_moves": 0} for g in range(n_games)]
    for _ply in range(200):
        active = [g for g in games if not g["board"].is_game_over(claim_draw=True)]
        if not active:
            break
        bot_turn = [g for g in active if (g["board"].turn == chess.WHITE) == g["bot_white"]]
        opp_turn = [g for g in active if g not in bot_turn]
        if bot_turn:
            res = policy(bot_model, m, [g["hist"][-8:] for g in bot_turn], bot_cfg["elo"], temp=bot_cfg.get("temp", 1.0),
                         filter_hang=bot_cfg.get("filter", False), rng=rng)
            for g, (u, _) in zip(bot_turn, res):
                b = g["board"]
                mv = chess.Move.from_uci(u)
                before = b.copy(stack=False)
                b.push(mv)
                g["bot_moves"] += 1
                g["hang"] += queen_hung(b, before.turn, mv, before)
                g["hist"].append(b.copy(stack=False))
        if opp_turn:
            res = policy(opp_model, m, [g["hist"][-8:] for g in opp_turn], opp_elo, rng=rng)
            for g, (u, _) in zip(opp_turn, res):
                g["board"].push(chess.Move.from_uci(u))
                g["hist"].append(g["board"].copy(stack=False))
    score = 0.0
    decisive = 0
    for g in games:
        b = g["board"]
        bot = chess.WHITE if g["bot_white"] else chess.BLACK
        if b.is_checkmate():
            score += 1.0 if b.turn != bot else 0.0
            decisive += 1
        elif b.is_game_over(claim_draw=True):
            score += 0.5
        else:  # 200플라이 미종료: 기물 차 3 이상이면 판정
            d = material(b, bot) - material(b, not bot)
            score += 1.0 if d >= 3 else 0.0 if d <= -3 else 0.5
    bm = sum(g["bot_moves"] for g in games)
    return {
        "score": round(score / n_games, 3),
        "checkmates": decisive,
        "queen_hangs_per_game": round(sum(g["hang"] for g in games) / n_games, 2),
        "queen_hang_per_100_moves": round(100 * sum(g["hang"] for g in games) / bm, 2),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=40)
    args = ap.parse_args()
    random.seed(0)
    m = Maia3("maia3-5m")
    base = m.model.eval()
    ft = copy.deepcopy(base)
    ft.load_state_dict(torch.load(DATA / "c3" / "maia3-5m-gilhyeon.pt")["model_state_dict"])
    ft.eval()
    games = load_games()

    t0 = time.time()
    results = {"real_vs_model": real_moves_check(ft, m, games, load_positions())}
    print(json.dumps(results, indent=2), flush=True)

    bots = {
        "현재(미세조정, Elo900, T1)": (ft, {"elo": 900}),
        "미세조정 Elo1500 입력": (ft, {"elo": 1500}),
        "미세조정 T0.5": (ft, {"elo": 900, "temp": 0.5}),
        "미세조정 + 퀸 헌납 필터": (ft, {"elo": 900, "filter": True}),
        "미세조정 Elo1200": (ft, {"elo": 1200}),
        "미세조정 Elo1900": (ft, {"elo": 1900}),
        "미세조정 Elo1900 + 필터": (ft, {"elo": 1900, "filter": True}),
        "원본 Maia-3 Elo1500": (base, {"elo": 1500}),
        "원본 Maia-3 Elo1900": (base, {"elo": 1900}),
    }
    results["matches"] = {}
    for opp_elo in (1100, 1500):
        for name, (model, cfg) in bots.items():
            r = play_match(model, cfg, base, opp_elo, m, args.games)
            results["matches"][f"{name} vs 원본Maia-3 Elo{opp_elo}"] = r
            print(f"{name:28s} vs Elo{opp_elo}: {r}  ({time.time() - t0:.0f}s)", flush=True)
    (DATA / "strength_results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
