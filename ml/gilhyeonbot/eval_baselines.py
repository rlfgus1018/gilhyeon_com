"""C2 기준선 평가 — 학습 전 모델이 내 수를 얼마나 맞히는가 (plan.md §16 C2).

    python eval_baselines.py

- 지표: 실제로 둔 수의 top-1 / top-3 일치율, NLL(낮을수록 좋음).
- 레이팅 입력값·히스토리 방식은 val에서 NLL 최소로 고르고, test에는 고른 값만 쓴다.
- 비교: 무작위 합법 수 / 오프닝 북 / Maia-2(rapid) / Maia-3 5M·23M.
결과는 data/c2_results.json.
"""

from __future__ import annotations

import json
import math
import time

import chess
import torch

from common import DATA, Maia3, Scorer, build_book, history_boards, load_games, load_positions

torch.set_num_threads(max(1, torch.get_num_threads()))
MAIA3_ELOS = list(range(0, 2001, 100))
MAIA2_ELOS = [1000] + list(range(1150, 2000, 100)) + [2100]  # 버킷 대표값(<1100, 1100-1199, …, >=2000)


def random_baseline(positions):
    n = len(positions)
    legal = [chess.Board(p["fen"]).legal_moves.count() for p in positions]
    return {
        "n": n,
        "top1": round(sum(1 / k for k in legal) / n, 4),
        "top3": round(sum(min(3, k) / k for k in legal) / n, 4),
        "nll": round(sum(math.log(k) for k in legal) / n, 4),
    }


def book_baseline(reference, positions):
    book = build_book(reference)
    covered = [p for p in positions if p["key"] in book]
    s = Scorer()
    for p in covered:
        s.add(book[p["key"]], p["move"], p["ply"])
    r = s.result()
    r["coverage"] = round(len(covered) / len(positions), 4)
    return r, book


# ── Maia-3 ────────────────────────────────────────────────────────────────
def maia3_inputs(m: Maia3, positions, games, real_history: bool):
    tokens, legal = [], []
    for p in positions:
        boards = history_boards(games[p["game_id"]]["moves"], p["ply"], m.cfg.history)
        tokens.append(m.encode(boards, real_history))
        legal.append(m.legal(boards[-1]))
    return torch.stack(tokens), legal


def maia3_eval(m, tokens, legal, positions, elo, offset: bool, batch=512):
    s = Scorer()
    for i in range(0, len(positions), batch):
        chunk = positions[i : i + batch]
        if offset:  # 상대는 실제 레이팅 차이만큼 이동
            oppo = [max(0, elo + (p["opp_rating"] - p["my_rating"])) for p in chunk]
        else:
            oppo = elo
        probs = m.probs(tokens[i : i + batch], legal[i : i + batch], elo, oppo)
        for p, pr in zip(chunk, probs):
            s.add(pr, p["move"], p["ply"])
    return s.result()


def run_maia3(name, val, test, games):
    t0 = time.time()
    m = Maia3(name)
    params = sum(x.numel() for x in m.model.parameters())
    grid = []
    inputs = {}
    for real in (True, False):
        inputs[real] = {
            "val": maia3_inputs(m, val, games, real),
            "test": maia3_inputs(m, test, games, real),
        }
        for offset in (False, True):
            for elo in MAIA3_ELOS:
                r = maia3_eval(m, *inputs[real]["val"], val, elo, offset)
                grid.append({"real_history": real, "opp_offset": offset, "elo": elo, **r})
    best = min(grid, key=lambda g: g["nll"])
    cfg = {k: best[k] for k in ("real_history", "opp_offset", "elo")}
    test_r = maia3_eval(m, *inputs[cfg["real_history"]]["test"], test, cfg["elo"], cfg["opp_offset"])
    val_curve = [
        {"elo": g["elo"], "top1": g["top1"], "nll": g["nll"]}
        for g in grid
        if g["real_history"] == cfg["real_history"] and g["opp_offset"] == cfg["opp_offset"]
    ]
    return {
        "params": params,
        "chosen": cfg,
        "val": {k: best[k] for k in ("n", "top1", "top3", "nll", "by_phase")},
        "test": test_r,
        "val_curve": val_curve,
        "variants_at_best_elo": [
            {k: g[k] for k in ("real_history", "opp_offset", "top1", "nll")}
            for g in grid
            if g["elo"] == cfg["elo"]
        ],
        "seconds": round(time.time() - t0, 1),
    }, m, inputs[cfg["real_history"]]["test"], cfg


# ── Maia-2 ────────────────────────────────────────────────────────────────
@torch.no_grad()
def run_maia2(val, test):
    from maia2 import inference, model
    from maia2.utils import mirror_move

    t0 = time.time()
    net = model.from_pretrained(type="rapid", device="cpu")
    net.eval()
    all_moves_dict, elo_dict, _ = inference.prepare()
    params = sum(x.numel() for x in net.parameters())
    rev = {v: k for k, v in all_moves_dict.items()}

    def encode(positions):
        boards, legal = [], []
        for p in positions:
            b, _, _, lm = inference.preprocessing(p["fen"], 1500, 1500, elo_dict, all_moves_dict)
            boards.append(b)
            legal.append(lm)
        return torch.stack(boards), torch.stack(legal)

    def evaluate(positions, enc, elo):
        boards, legal = enc
        cat = inference.map_to_category(elo, elo_dict)
        s = Scorer()
        for i in range(0, len(positions), 256):
            b = boards[i : i + 256]
            e = torch.full((len(b),), cat, dtype=torch.long)
            logits, _, _ = net(b, e, e)
            lm = legal[i : i + 256]
            logits = logits.masked_fill(lm == 0, float("-inf"))
            probs = torch.softmax(logits, dim=-1)
            for p, row in zip(positions[i : i + 256], probs):
                black = p["fen"].split()[1] == "b"
                idx = row.nonzero(as_tuple=True)[0].tolist()
                d = {}
                for j in idx:
                    u = rev[j]
                    d[mirror_move(u) if black else u] = row[j].item()
                s.add(d, p["move"], p["ply"])
        return s.result()

    ev, et = encode(val), encode(test)
    grid = [{"elo": e, **evaluate(val, ev, e)} for e in MAIA2_ELOS]
    best = min(grid, key=lambda g: g["nll"])
    return {
        "params": params,
        "chosen": {"elo": best["elo"]},
        "val": {k: best[k] for k in ("n", "top1", "top3", "nll", "by_phase")},
        "test": evaluate(test, et, best["elo"]),
        "val_curve": [{"elo": g["elo"], "top1": g["top1"], "nll": g["nll"]} for g in grid],
        "seconds": round(time.time() - t0, 1),
    }


def main() -> None:
    games = load_games()
    train, val, test = (load_positions((s,)) for s in ("train", "val", "test"))
    results: dict = {"n": {"train": len(train), "val": len(val), "test": len(test)}}

    results["random"] = {"val": random_baseline(val), "test": random_baseline(test)}
    bv, _ = book_baseline(train, val)
    bt, book = book_baseline(train + val, test)
    results["book"] = {"val": bv, "test": bt}
    print("random/book done", flush=True)

    results["maia2_rapid"] = run_maia2(val, test)
    print("maia2 done", flush=True)

    for name in ("maia3-5m", "maia3-23m"):
        r, m, (tok, legal), cfg = run_maia3(name, val, test, games)
        # 북 + 모델 조합: 북에 있으면 0.8·북 + 0.2·모델(북에 없는 수도 확률을 남긴다), 없으면 모델
        s = Scorer()
        probs = []
        for i in range(0, len(test), 512):
            chunk = test[i : i + 512]
            oppo = (
                [max(0, cfg["elo"] + p["opp_rating"] - p["my_rating"]) for p in chunk]
                if cfg["opp_offset"]
                else cfg["elo"]
            )
            probs += m.probs(tok[i : i + 512], legal[i : i + 512], cfg["elo"], oppo)
        for p, pr in zip(test, probs):
            bk = book.get(p["key"])
            if bk:
                pr = {u: 0.2 * q + 0.8 * bk.get(u, 0.0) for u, q in pr.items()}
            s.add(pr, p["move"], p["ply"])
        r["test_with_book"] = s.result()
        results[name] = r
        print(f"{name} done", flush=True)

    (DATA / "c2_results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n| 모델 | 설정 | val top1 | test top1 | test top3 | test NLL |")
    print("|---|---|---|---|---|---|")
    for key, label in (("random", "무작위"), ("book", "북(커버 국면만)")):
        r = results[key]
        print(f"| {label} | - | {r['val']['top1']} | {r['test']['top1']} | {r['test']['top3']} | {r['test']['nll']} |")
    for key in ("maia2_rapid", "maia3-5m", "maia3-23m"):
        r = results[key]
        print(f"| {key} ({r['params'] / 1e6:.1f}M) | {r['chosen']} | {r['val']['top1']} | {r['test']['top1']} | {r['test']['top3']} | {r['test']['nll']} |")
    for key in ("maia3-5m", "maia3-23m"):
        r = results[key]["test_with_book"]
        print(f"| {key} + 북 | | | {r['top1']} | {r['top3']} | {r['nll']} |")
    print(f"\n북 커버리지 test {results['book']['test']['coverage']}")


if __name__ == "__main__":
    main()
