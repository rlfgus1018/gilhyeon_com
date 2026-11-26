"""C4 내보내기 — 미세조정 모델을 ONNX로, 오프닝 북·정합성 픽스처를 JSON으로 (plan.md §16 C4).

    python export.py

산출물 (사이트에서 쓰는 것만 저장소에 들어간다)
  public/models/gilhyeonbot/v1/model.onnx   정책 로짓만 내는 모델 (int8 또는 fp32, 아래 기준으로 선택)
  public/models/gilhyeonbot/v1/book.json    국면 키 → 내 수 빈도 (2회 이상 나온 국면만)
  public/models/gilhyeonbot/v1/meta.json    입력 규격·Elo·파일 해시
  tests/fixtures/gilhyeonbot/parity.json    Python ↔ JS 정합성 테스트용 국면·기대값
작업 파일: data/c4/ (fp32·int8 ONNX, 평가 결과)
"""

from __future__ import annotations

import copy
import hashlib
import json
import random
import shutil

import chess
import numpy as np
import onnxruntime as ort
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic

from common import DATA, ROOT, Maia3, history_boards, load_games, load_positions, phase
from finetune import ELO, build

VERSION = "v1"
REPO = ROOT.parent.parent
PUBLIC = REPO / "public" / "models" / "gilhyeonbot" / VERSION
FIXTURES = REPO / "tests" / "fixtures" / "gilhyeonbot"
WORK = DATA / "c4"
# int8 채택 기준: fp32 대비 test NLL 악화 0.01 이하, top-1 하락 0.5%p 이하
MAX_NLL_LOSS = 0.01
MAX_TOP1_LOSS = 0.005


class ExportRMSNorm(torch.nn.Module):
    """torch.nn.RMSNorm과 같은 계산을 opset 17 기본 연산으로 (aten::rms_norm은 내보내기 불가)."""

    def __init__(self, src: torch.nn.RMSNorm):
        super().__init__()
        self.eps = src.eps
        self.weight = src.weight

    def forward(self, x):
        eps = self.eps if self.eps is not None else torch.finfo(x.dtype).eps
        y = x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + eps)
        return y * self.weight if self.weight is not None else y


def replace_rms_norm(module: torch.nn.Module) -> int:
    n = 0
    for name, child in module.named_children():
        if isinstance(child, torch.nn.RMSNorm):
            assert len(child.normalized_shape) == 1
            setattr(module, name, ExportRMSNorm(child))
            n += 1
        else:
            n += replace_rms_norm(child)
    return n


class PolicyOnly(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, tokens, self_elo, oppo_elo):
        logits, _, _ = self.model(tokens, self_elo, oppo_elo)
        return logits


def export_fp32(model, d_in: int, path) -> None:
    wrapper = PolicyOnly(model).eval()
    x = torch.zeros(2, 64, d_in)
    e = torch.full((2,), ELO, dtype=torch.long)
    torch.onnx.export(
        wrapper,
        (x, e, e),
        str(path),
        input_names=["tokens", "self_elo", "oppo_elo"],
        output_names=["logits"],
        dynamic_axes={"tokens": {0: "batch"}, "self_elo": {0: "batch"}, "oppo_elo": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=17,
        dynamo=False,
    )


def ort_logits(sess, x: np.ndarray) -> np.ndarray:
    out = []
    for i in range(0, len(x), 256):
        xb = x[i : i + 256]
        e = np.full((len(xb),), ELO, dtype=np.int64)
        out.append(sess.run(["logits"], {"tokens": xb, "self_elo": e, "oppo_elo": e})[0])
    return np.concatenate(out)


def metrics(logits: np.ndarray, d) -> dict:
    lg = torch.from_numpy(logits).float().masked_fill(~d["mask"], float("-inf"))
    lp = torch.log_softmax(lg, dim=-1)
    y = d["y"]
    top3 = lp.topk(3, dim=-1).indices
    return {
        "top1": round((top3[:, 0] == y).float().mean().item(), 4),
        "top3": round((top3 == y[:, None]).any(-1).float().mean().item(), 4),
        "nll": round((-lp.gather(1, y[:, None])).mean().item(), 4),
    }


def sha256(path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_book(positions) -> dict:
    from collections import Counter, defaultdict

    counts: dict[str, Counter] = defaultdict(Counter)
    for p in positions:
        counts[p["key"]][p["move"]] += 1
    return {
        k: dict(sorted(c.items(), key=lambda kv: -kv[1]))
        for k, c in sorted(counts.items())
        if sum(c.values()) >= 2
    }


def pick_fixtures(positions, games, m: Maia3, n_random: int = 44) -> list[dict]:
    """무작위 국면 + 특수 규칙(앙파상 가능, 승격, 캐슬링 가능, 흑 차례) 국면."""
    rng = random.Random(0)
    chosen, seen = [], set()

    def add(p):
        if (p["game_id"], p["ply"]) not in seen:
            seen.add((p["game_id"], p["ply"]))
            chosen.append(p)

    special = {"en_passant": None, "promotion": None, "castle_white": None, "castle_black": None, "short_history": None}
    for p in positions:
        b = chess.Board(p["fen"])
        if special["en_passant"] is None and any(b.is_en_passant(mv) for mv in b.legal_moves):
            special["en_passant"] = p
        if special["promotion"] is None and any(mv.promotion for mv in b.legal_moves):
            special["promotion"] = p
        if any(b.is_castling(mv) for mv in b.legal_moves):
            key = "castle_white" if b.turn == chess.WHITE else "castle_black"
            special[key] = special[key] or p
        if special["short_history"] is None and 0 < p["ply"] < 7 and b.turn == chess.BLACK:
            special["short_history"] = p
    for p in special.values():
        if p is not None:
            add(p)
    add(next(p for p in positions if p["ply"] == 0))  # 시작 국면
    for p in rng.sample([p for p in positions if p["split"] == "test"], n_random):
        add(p)
    return chosen


def main() -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    FIXTURES.mkdir(parents=True, exist_ok=True)

    m = Maia3("maia3-5m")
    ckpt = torch.load(DATA / "c3" / "maia3-5m-gilhyeon.pt")
    model = copy.deepcopy(m.model)
    model.load_state_dict(ckpt["model_state_dict"])
    model.eval()
    with torch.no_grad():
        probe = torch.randn(4, 64, m.cfg.history * 12 + 1)
        e4 = torch.full((4,), ELO, dtype=torch.long)
        before = model(probe, e4, e4)[0]
        n_rms = replace_rms_norm(model)
        after = model(probe, e4, e4)[0]
    rms_diff = float((before - after).abs().max())
    print(f"RMSNorm {n_rms}개 교체, 출력 최대 차이 {rms_diff:.2e}")
    games = load_games()
    te = build(m, load_positions(("test",)), games)
    d_in = te["x"].shape[-1]

    # 1) fp32 내보내기 + PyTorch와 수치 비교
    fp32 = WORK / "model.fp32.onnx"
    export_fp32(model, d_in, fp32)
    s32 = ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"])
    x = te["x"].numpy().astype(np.float32)
    with torch.no_grad():
        ref = torch.cat([PolicyOnly(model)(te["x"][i : i + 256], torch.full((len(te["x"][i : i + 256]),), ELO), torch.full((len(te["x"][i : i + 256]),), ELO)) for i in range(0, len(x), 256)]).numpy()
    l32 = ort_logits(s32, x)
    max_diff_fp32 = float(np.abs(l32 - ref).max())

    # 2) int8 동적 양자화
    int8 = WORK / "model.int8.onnx"
    quantize_dynamic(str(fp32), str(int8), weight_type=QuantType.QInt8)
    s8 = ort.InferenceSession(str(int8), providers=["CPUExecutionProvider"])
    l8 = ort_logits(s8, x)

    res = {
        "torch": metrics(ref, te),
        "onnx_fp32": metrics(l32, te),
        "onnx_int8": metrics(l8, te),
        "max_abs_logit_diff_fp32_vs_torch": max_diff_fp32,
        "rms_norm_replaced": {"count": n_rms, "max_abs_diff": rms_diff},
        "size_bytes": {"fp32": fp32.stat().st_size, "int8": int8.stat().st_size},
    }
    use_int8 = (
        res["onnx_int8"]["nll"] - res["onnx_fp32"]["nll"] <= MAX_NLL_LOSS
        and res["onnx_fp32"]["top1"] - res["onnx_int8"]["top1"] <= MAX_TOP1_LOSS
    )
    res["chosen"] = "int8" if use_int8 else "fp32"
    chosen_path = int8 if use_int8 else fp32
    sess = s8 if use_int8 else s32
    shutil.copyfile(chosen_path, PUBLIC / "model.onnx")
    ops = sorted({n.op_type for n in __import__("onnx").load(str(chosen_path)).graph.node})
    res["ops"] = ops

    # 3) 오프닝 북 — 사이트용은 전체 기보(train+val+test)로 만든다
    all_pos = load_positions()
    book = build_book(all_pos)
    (PUBLIC / "book.json").write_text(json.dumps(book, separators=(",", ":")), encoding="utf-8")
    res["book_positions"] = len(book)

    # 4) 메타
    meta = {
        "version": VERSION,
        "model": "maia3-5m fine-tuned on chess.com kaion1018 (plan.md §16.9)",
        "license": "AGPL-3.0",
        "elo": ELO,
        "history": m.cfg.history,
        "tokenDim": d_in,
        "numMoves": len(m.all_moves),
        "quantization": res["chosen"],
        "sha256": {"model.onnx": sha256(PUBLIC / "model.onnx"), "book.json": sha256(PUBLIC / "book.json")},
    }
    (PUBLIC / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    # 5) 정합성 픽스처: 국면별 수순·기대 키·상위 5수 확률, 일부 국면은 입력 텐서 전체
    fx_pos = pick_fixtures(all_pos, games, m)
    items = []
    for i, p in enumerate(fx_pos):
        boards = history_boards(games[p["game_id"]]["moves"], p["ply"], m.cfg.history)
        tok = m.encode(boards, real_history=True).numpy().astype(np.float32)
        legal = m.legal(boards[-1])
        e = np.full((1,), ELO, dtype=np.int64)
        logits = sess.run(["logits"], {"tokens": tok[None], "self_elo": e, "oppo_elo": e})[0][0]
        idx = np.array([j for _, j in legal])
        lg = logits[idx] - logits[idx].max()
        pr = np.exp(lg) / np.exp(lg).sum()
        order = np.argsort(-pr)[:5]
        item = {
            "moves": games[p["game_id"]]["moves"][: p["ply"]],
            "fen": p["fen"],
            "key": p["key"],
            "phase": phase(p["ply"]),
            "legalCount": len(legal),
            "top": [[legal[k][0], round(float(pr[k]), 6)] for k in order],
            "legalIndices": sorted(int(j) for j in idx),
        }
        if i < 8:  # 텐서 전체 비교용: 0이 아닌 칸만 [square, channel]
            item["tokenNonzero"] = [[int(s), int(c)] for s, c in zip(*np.nonzero(tok))]
        items.append(item)
    (FIXTURES / "parity.json").write_text(
        json.dumps({"elo": ELO, "history": m.cfg.history, "tokenDim": d_in, "numMoves": len(m.all_moves), "positions": items}),
        encoding="utf-8",
    )
    res["fixtures"] = len(items)

    (WORK / "c4_results.json").write_text(json.dumps(res, indent=2), encoding="utf-8")
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
