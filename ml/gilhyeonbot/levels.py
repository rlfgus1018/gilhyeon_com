"""C7 난이도 — 단계별 Elo 입력의 강함·나다움 측정, policy.json levels·정합성 픽스처 (plan.md §17 C7).

    python levels.py             # 측정만: data/c7_results.json
    python levels.py --write     # 측정 + policy.json에 levels, tests/fixtures/gilhyeonbot/levels.json

나다움 = 사이트와 같은 모델(int8 ONNX)·같은 샘플링(온도·최소 확률)에서 test 국면의 "내가 실제로 둔 수" 확률·NLL·top-1.
강함 = analyze_strength.play_match (미세조정 fp32 vs 원본 Maia-3에 1100/1500 입력, 40판). 인위적 필터 없음.
"""

from __future__ import annotations

import argparse
import copy
import json
import math

import numpy as np
import onnxruntime as ort
import torch

from analyze_strength import play_match
from common import DATA, Maia3, history_boards, load_games, load_positions
from export import FIXTURES, PUBLIC
from finetune import build
from tune_policy import legal_probs

# 단계 정의 (plan.md §17.2). 3단계: 1900 vs 2200 측정 후 2200 확정(vs1500 0.63→0.79, 내 수 확률 38.1→37.5%).
# §17.7: 모든 단계에 퀸 헌납 수 제외(내 실제 수는 1.6%만 해당, 나다움 손실 없음). 3단계는 샘플링 때문에
# Elo 2200 입력으로도 Stockfish 척도 ~1650에 그쳐 온도 0.25로 낮춤(~1950, eval_vs_stockfish.py).
LEVELS = [
    {"id": 1, "name": "평소의 길현", "elo": 900, "avoidQueenHang": True},
    {"id": 2, "name": "각성한 길현", "elo": 1500, "avoidQueenHang": True},
    {"id": 3, "name": "죽음을 각오한 길현", "elo": 2200, "temperature": 0.25, "avoidQueenHang": True},
]
CANDIDATE_ELOS = [900, 1200, 1500, 1900, 2200]
SIM_ELOS = [2200]  # 900~1900은 17.1에서 측정함
OPP_ELOS = [1100, 1500]


def ort_logits_elo(sess, x: np.ndarray, elo: int) -> np.ndarray:
    out = []
    for i in range(0, len(x), 256):
        xb = x[i : i + 256].astype(np.float32)
        e = np.full((len(xb),), elo, dtype=np.int64)
        out.append(sess.run(["logits"], {"tokens": xb, "self_elo": e, "oppo_elo": e})[0])
    return np.concatenate(out)


def likeness(rows, temperature: float, min_p: float) -> dict:
    """사이트 샘플링 분포 기준 내 실제 수 확률·NLL·top-1."""
    p_sum = nll = top1 = 0.0
    for _ucis, lg, a in rows:
        z = np.exp(lg / temperature - (lg / temperature).max())
        q = z / z.sum()
        best = int(q.argmax())
        top1 += best == a
        keep = (q >= min_p) | (np.arange(len(q)) == best)
        q = np.where(keep, q, 0.0)
        q = q / q.sum()
        p_sum += q[a]
        nll += -math.log(max(q[a], 1e-12))
    n = len(rows)
    return {"p_actual": round(float(p_sum) / n, 4), "nll": round(nll / n, 4), "top1": round(top1 / n, 4)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--games", type=int, default=40)
    ap.add_argument("--no-sim", action="store_true", help="시뮬레이션 생략(기존 c7_results.json의 값 유지)")
    args = ap.parse_args()

    policy = json.loads((PUBLIC / "policy.json").read_text(encoding="utf-8"))
    m = Maia3("maia3-5m")
    games = load_games()
    test = load_positions(("test",))
    sess = ort.InferenceSession(str(PUBLIC / "model.onnx"), providers=["CPUExecutionProvider"])
    dt = build(m, test, games)

    res: dict = {"likeness_test": {}, "simulation": {}}
    for elo in CANDIDATE_ELOS:
        rows = legal_probs(ort_logits_elo(sess, dt["x"].numpy(), elo), dt, test, m)
        res["likeness_test"][elo] = likeness(rows, policy["temperature"], policy["minProb"])
        print("likeness", elo, res["likeness_test"][elo], flush=True)

    base = m.model.eval()
    ft = copy.deepcopy(base)
    ft.load_state_dict(torch.load(DATA / "c3" / "maia3-5m-gilhyeon.pt")["model_state_dict"])
    ft.eval()
    if args.no_sim and (DATA / "c7_results.json").exists():
        res["simulation"] = json.loads((DATA / "c7_results.json").read_text(encoding="utf-8"))["simulation"]
    for elo in [] if args.no_sim else SIM_ELOS:
        for opp in OPP_ELOS:
            r = play_match(ft, {"elo": elo}, base, opp, m, args.games)
            res["simulation"][f"ft Elo{elo} vs {opp}"] = r
            print("sim", elo, opp, r, flush=True)

    (DATA / "c7_results.json").write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    if not args.write:
        return

    # policy.json: levels 추가 (elo 필드는 1단계 = 진짜 나, 하위 호환)
    policy["levels"] = LEVELS
    policy["defaultLevel"] = 2
    (PUBLIC / "policy.json").write_text(json.dumps(policy, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # 정합성 픽스처: parity.json 국면 앞 12개를 단계별 Elo로 — 상위 5수 확률
    parity = json.loads((FIXTURES / "parity.json").read_text(encoding="utf-8"))
    items = []
    for lv in LEVELS:
        e = np.full((1,), lv["elo"], dtype=np.int64)
        for p in parity["positions"][:12]:
            boards = history_boards(p["moves"], len(p["moves"]), m.cfg.history)
            tok = m.encode(boards, real_history=True).numpy().astype(np.float32)
            legal = m.legal(boards[-1])
            logits = sess.run(["logits"], {"tokens": tok[None], "self_elo": e, "oppo_elo": e})[0][0]
            idx = np.array([j for _, j in legal])
            lg = logits[idx] - logits[idx].max()
            pr = np.exp(lg) / np.exp(lg).sum()
            order = np.argsort(-pr)[:5]
            items.append({"level": lv["id"], "elo": lv["elo"], "moves": p["moves"], "fen": p["fen"],
                          "top": [[legal[k][0], round(float(pr[k]), 6)] for k in order]})
    (FIXTURES / "levels.json").write_text(json.dumps({"levels": LEVELS, "positions": items}, ensure_ascii=False), encoding="utf-8")
    print("wrote policy.json levels, levels.json", len(items))


if __name__ == "__main__":
    main()
