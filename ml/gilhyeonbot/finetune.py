"""C3 미세조정 — Maia-3 5M을 내 기보로 조정한다 (plan.md §16 C3).

    python finetune.py            # 설정 탐색(val) → 최적 설정 시드 3개 → test
    python finetune.py --quick    # 동작 확인용(설정 1개, 1에폭)

- 입력은 C2에서 고른 그대로: 실제 직전 8국면 히스토리, Elo 900(자신·상대 동일).
- 손실: 합법 수만 남긴 소프트맥스의 교차 엔트로피 + λ·KL(원래 모델 ‖ 조정 모델).
  KL 항은 원래 모델(대규모 Lichess 학습)에서 너무 멀어지지 않게 붙잡는 정규화로,
  계획의 "유사 레이팅 공개 데이터 섞기"를 대신한다(월별 덤프가 수십 GB).
- 조기 종료·설정 선택은 val NLL, test는 마지막에 한 번만 본다.
결과: data/c3_results.json, data/c3/maia3-5m-gilhyeon.pt
"""

from __future__ import annotations

import argparse
import copy
import json
import time

import torch
import torch.nn.functional as F

from common import DATA, Maia3, history_boards, load_games, load_positions, phase

ELO = 900
BATCH = 128
MAX_EPOCHS = 8
PATIENCE = 2

CONFIGS = [
    {"name": "all-lr1e-5", "train": "all", "lr": 1e-5, "kl": 0.0},
    {"name": "all-lr3e-5", "train": "all", "lr": 3e-5, "kl": 0.0},
    {"name": "all-lr1e-4", "train": "all", "lr": 1e-4, "kl": 0.0},
    {"name": "all-lr1e-4-kl1", "train": "all", "lr": 1e-4, "kl": 1.0},
    {"name": "top2-lr1e-4", "train": "top2", "lr": 1e-4, "kl": 0.0},
    {"name": "top2-lr3e-4-kl1", "train": "top2", "lr": 3e-4, "kl": 1.0},
]
HEADS = ("last_ln", "proj_sq_from", "proj_sq_to", "promo_bias_proj")


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def build(m: Maia3, positions, games):
    tokens, masks, targets = [], [], []
    from maia3.utils import mirror_move

    for p in positions:
        boards = history_boards(games[p["game_id"]]["moves"], p["ply"], m.cfg.history)
        tokens.append(m.encode(boards, real_history=True))
        mask = torch.zeros(len(m.all_moves), dtype=torch.bool)
        for _, j in m.legal(boards[-1]):
            mask[j] = True
        masks.append(mask)
        mv = p["move"] if p["color"] == "white" else mirror_move(p["move"])
        targets.append(m.move_index[mv])
    return {
        "x": torch.stack(tokens),
        "mask": torch.stack(masks),
        "y": torch.tensor(targets),
        "phase": [phase(p["ply"]) for p in positions],
    }


def masked_logp(model, x, mask):
    n = len(x)
    elo = torch.full((n,), ELO, dtype=torch.long)
    logits, _, _ = model(x, elo, elo)
    return F.log_softmax(logits.float().masked_fill(~mask, float("-inf")), dim=-1)


@torch.no_grad()
def evaluate(model, d) -> dict:
    model.eval()
    hits1, hits3, nlls = [], [], []
    for i in range(0, len(d["x"]), 256):
        lp = masked_logp(model, d["x"][i : i + 256], d["mask"][i : i + 256])
        y = d["y"][i : i + 256]
        top3 = lp.topk(3, dim=-1).indices
        hits1 += (top3[:, 0] == y).tolist()
        hits3 += (top3 == y[:, None]).any(-1).tolist()
        nlls += (-lp.gather(1, y[:, None]).squeeze(1)).tolist()

    def agg(idx):
        n = len(idx)
        return {
            "n": n,
            "top1": round(sum(hits1[i] for i in idx) / n, 4),
            "top3": round(sum(hits3[i] for i in idx) / n, 4),
            "nll": round(sum(nlls[i] for i in idx) / n, 4),
        }

    out = agg(range(len(nlls)))
    out["by_phase"] = {
        ph: agg([i for i, q in enumerate(d["phase"]) if q == ph]) for ph in sorted(set(d["phase"]))
    }
    return out


@torch.no_grad()
def base_logp(model, d):
    model.eval()
    return torch.cat(
        [masked_logp(model, d["x"][i : i + 256], d["mask"][i : i + 256]) for i in range(0, len(d["x"]), 256)]
    )


def set_trainable(model, mode: str) -> int:
    n_layers = len(model.transformer.layers)
    for name, p in model.named_parameters():
        if mode == "all":
            p.requires_grad = True
        else:  # top2: 마지막 트랜스포머 블록 2개 + 정책 헤드
            p.requires_grad = name.startswith(HEADS) or any(
                name.startswith(f"transformer.layers.{k}.") for k in range(n_layers - 2, n_layers)
            )
    return sum(p.numel() for p in model.parameters() if p.requires_grad)


def train(base_model, cfg, tr, va, base_lp_tr, seed: int, max_epochs: int):
    torch.manual_seed(seed)
    model = copy.deepcopy(base_model)
    n_train = set_trainable(model, cfg["train"])
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=cfg["lr"], weight_decay=0.01)

    best = {"epoch": 0, **evaluate(model, va)}
    best_state = copy.deepcopy(model.state_dict())
    history = [{"epoch": 0, "val_top1": best["top1"], "val_nll": best["nll"]}]
    bad = 0
    for epoch in range(1, max_epochs + 1):
        model.train()
        perm = torch.randperm(len(tr["x"]))
        total = 0.0
        for i in range(0, len(perm), BATCH):
            idx = perm[i : i + BATCH]
            lp = masked_logp(model, tr["x"][idx], tr["mask"][idx])
            loss = F.nll_loss(lp, tr["y"][idx])
            if cfg["kl"] > 0:
                q = base_lp_tr[idx]
                legal = tr["mask"][idx]
                kl = (q.exp() * (q - lp)).masked_fill(~legal, 0.0).sum(-1).mean()
                loss = loss + cfg["kl"] * kl
            opt.zero_grad()
            loss.backward()
            opt.step()
            total += loss.item() * len(idx)
        r = evaluate(model, va)
        history.append({"epoch": epoch, "train_loss": round(total / len(perm), 4), "val_top1": r["top1"], "val_nll": r["nll"]})
        log(f"  {cfg['name']} seed{seed} ep{epoch} loss {total / len(perm):.4f} val top1 {r['top1']} nll {r['nll']}")
        if r["nll"] < best["nll"]:
            best = {"epoch": epoch, **r}
            best_state = copy.deepcopy(model.state_dict())
            bad = 0
        else:
            bad += 1
            if bad >= PATIENCE:
                break
    model.load_state_dict(best_state)
    return model, {"trainable_params": n_train, "best_epoch": best["epoch"], "val": best, "history": history}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()

    torch.set_num_threads(torch.get_num_threads())
    games = load_games()
    m = Maia3("maia3-5m")
    base = m.model
    log("데이터 인코딩")
    tr, va, te = (build(m, load_positions((s,)), games) for s in ("train", "val", "test"))
    base_lp_tr = base_logp(base, tr)
    results = {"elo": ELO, "base": {"val": evaluate(base, va), "test": evaluate(base, te)}, "search": []}
    log(f"기준(미조정) val {results['base']['val']['top1']} test {results['base']['test']['top1']}")

    configs = CONFIGS[:1] if args.quick else CONFIGS
    epochs = 1 if args.quick else MAX_EPOCHS
    for cfg in configs:
        t0 = time.time()
        _, r = train(base, cfg, tr, va, base_lp_tr, seed=0, max_epochs=epochs)
        r.update(cfg, seconds=round(time.time() - t0))
        results["search"].append(r)
        log(f"{cfg['name']}: best ep{r['best_epoch']} val top1 {r['val']['top1']} nll {r['val']['nll']} ({r['seconds']}s)")

    best_cfg = min(results["search"], key=lambda r: r["val"]["nll"])
    cfg = {k: best_cfg[k] for k in ("name", "train", "lr", "kl")}
    results["chosen"] = cfg

    seeds = [0] if args.quick else [0, 1, 2]
    finals = []
    for seed in seeds:
        model, r = train(base, cfg, tr, va, base_lp_tr, seed=seed, max_epochs=epochs)
        r["test"] = evaluate(model, te)
        finals.append((model, r))
        log(f"최종 seed{seed}: val top1 {r['val']['top1']} test top1 {r['test']['top1']} nll {r['test']['nll']}")
    results["final_seeds"] = [
        {"seed": s, "best_epoch": r["best_epoch"], "val": r["val"], "test": r["test"]}
        for s, (_, r) in zip(seeds, finals)
    ]
    # 저장할 모델: val NLL이 가장 낮은 시드 (test는 선택에 쓰지 않는다)
    model, r = min(finals, key=lambda f: f[1]["val"]["nll"])
    results["saved_seed"] = seeds[finals.index((model, r))]

    out = DATA / "c3"
    out.mkdir(parents=True, exist_ok=True)
    if not args.quick:
        torch.save({"model_state_dict": model.state_dict(), "elo": ELO, "config": cfg}, out / "maia3-5m-gilhyeon.pt")
    (DATA / ("c3_results_quick.json" if args.quick else "c3_results.json")).write_text(
        json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    log("완료")


if __name__ == "__main__":
    main()
