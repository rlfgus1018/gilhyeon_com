"""C5 수 선택 정책 조정 — 온도·북 비중·최소 확률·생각 시간 (plan.md §16 C5).

    python tune_policy.py

사이트와 같은 모델(public/models/gilhyeonbot/v1/model.onnx, int8)로 val에서 고르고 test로 확인한다.
- 온도 T, 북 비중 w: 샘플링 분포에서 "내가 실제로 둔 수"의 NLL이 가장 낮은 값.
  분포 = (1−w)·softmax(logits/T) + w·북빈도  (북에 있는 국면만 섞는다)
- 최소 확률 컷: 이보다 낮은 수는 샘플링에서 뺀다. 내 실제 수가 잘려 나가는 비율이 val 1% 이하인 가장 큰 값.
- 생각 시간: 래피드 기보의 내 수 번호 구간별 소요 시간 분위수(5%~95%).
출력: public/models/gilhyeonbot/v1/policy.json, data/c5_results.json
"""

from __future__ import annotations

import json
import math
import statistics

import numpy as np
import onnxruntime as ort

from common import DATA, Maia3, build_book, load_games, load_positions
from export import PUBLIC, ort_logits
from finetune import build

TEMPS = [round(0.6 + 0.1 * i, 1) for i in range(11)]  # 0.6 ~ 1.6
BOOK_WEIGHTS = [0.0, 0.25, 0.5, 0.75, 0.9]
MIN_PROBS = [0.0, 0.002, 0.005, 0.01, 0.02, 0.03]
MAX_EXCLUDED = 0.01
TIME_BUCKETS = [("1-10", 1, 10), ("11-20", 11, 20), ("21-40", 21, 40), ("41+", 41, 10**9)]
# 사이트에서 실제로 기다리는 시간 = clamp(뽑은 시간 × scale, min, max) 초 — 실제 래피드 속도는 웹에서 너무 길다
DELAY = {"scale": 0.25, "minSeconds": 0.4, "maxSeconds": 3.0}


def legal_probs(logits: np.ndarray, d, positions, m: Maia3):
    """국면별 (합법 수 UCI 목록, 로짓 배열, 실제 수 위치)."""
    rows = []
    mask = d["mask"].numpy()
    y = d["y"].numpy()
    for i, p in enumerate(positions):
        idx = np.nonzero(mask[i])[0]
        # 인덱스 → 원래 UCI (흑은 뒤집힘)
        from maia3.utils import mirror_move

        ucis = [m.all_moves[j] if p["color"] == "white" else mirror_move(m.all_moves[j]) for j in idx]
        rows.append((ucis, logits[i, idx].astype(np.float64), int(np.nonzero(idx == y[i])[0][0])))
    return rows


def dist(lg: np.ndarray, t: float) -> np.ndarray:
    z = lg / t
    z = np.exp(z - z.max())
    return z / z.sum()


def evaluate(rows, positions, book, t: float, w: float, min_p: float = 0.0) -> dict:
    nll, p_actual, excluded, book_used = 0.0, 0.0, 0, 0
    for (ucis, lg, a), p in zip(rows, positions):
        q = dist(lg, t)
        if min_p > 0:
            keep = q >= min_p
            keep[q.argmax()] = True
            if not keep[a]:
                excluded += 1
            q = np.where(keep, q, 0.0)
            q = q / q.sum()
        entry = book.get(p["key"]) if w > 0 else None
        if entry:
            book_used += 1
            total = sum(entry.values())
            b = np.array([entry.get(u, 0) / total for u in ucis])
            q = (1 - w) * q + w * b
        pa = q[a]
        p_actual += pa
        nll += -math.log(max(pa, 1e-12))
    n = len(rows)
    return {
        "T": t,
        "w": w,
        "min_p": min_p,
        "nll": round(nll / n, 4),
        "p_actual": round(p_actual / n, 4),
        "excluded": round(excluded / n, 4),
        "book_positions": book_used,
    }


def time_quantiles(positions, games) -> dict:
    out = {}
    for label, lo, hi in TIME_BUCKETS:
        xs = sorted(
            p["time_spent"]
            for p in positions
            if p["time_spent"] is not None
            and games[p["game_id"]]["time_class"] == "rapid"
            and lo <= p["ply"] // 2 + 1 <= hi
        )
        qs = statistics.quantiles(xs, n=20)  # 5%, 10%, …, 95%
        out[label] = {"from": lo, "to": hi if hi < 10**9 else None, "n": len(xs), "quantiles": [round(v, 1) for v in qs]}
    return out


def main() -> None:
    m = Maia3("maia3-5m")
    games = load_games()
    train, val, test = (load_positions((s,)) for s in ("train", "val", "test"))
    sess = ort.InferenceSession(str(PUBLIC / "model.onnx"), providers=["CPUExecutionProvider"])

    dv, dt = build(m, val, games), build(m, test, games)
    rv = legal_probs(ort_logits(sess, dv["x"].numpy()), dv, val, m)
    rt = legal_probs(ort_logits(sess, dt["x"].numpy()), dt, test, m)
    book_v, book_t = build_book(train), build_book(train + val)

    # 1) 온도 × 북 비중 (val NLL)
    grid = [evaluate(rv, val, book_v, t, w) for t in TEMPS for w in BOOK_WEIGHTS]
    best = min(grid, key=lambda g: g["nll"])
    t, w = best["T"], best["w"]

    # 2) 최소 확률 컷: 내 실제 수 제외 비율 ≤ 1%인 가장 큰 값
    cuts = [evaluate(rv, val, book_v, t, w, mp) for mp in MIN_PROBS]
    min_p = max((c["min_p"] for c in cuts if c["excluded"] <= MAX_EXCLUDED), default=0.0)

    results = {
        "chosen": {"temperature": t, "bookWeight": w, "minProb": min_p},
        "val_grid_best5": sorted(grid, key=lambda g: g["nll"])[:5],
        "val_by_temperature_w0": [g for g in grid if g["w"] == 0.0],
        "val_min_prob": cuts,
        "test": {
            "plain(T=1,w=0)": evaluate(rt, test, book_t, 1.0, 0.0),
            "chosen_no_cut": evaluate(rt, test, book_t, t, w),
            "chosen": evaluate(rt, test, book_t, t, w, min_p),
        },
    }

    all_pos = train + val + test
    policy = {
        "version": "v1",
        "elo": 900,
        "temperature": t,
        "bookWeight": w,
        "bookMinCount": 2,
        "minProb": min_p,
        "thinkTime": {"buckets": time_quantiles(all_pos, games), **DELAY},
    }
    (PUBLIC / "policy.json").write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8")
    (DATA / "c5_results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results, indent=2))
    print(json.dumps(policy["thinkTime"], indent=2))


if __name__ == "__main__":
    main()
