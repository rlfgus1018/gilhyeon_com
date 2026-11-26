"""C2 이후 단계가 함께 쓰는 데이터 로드·모델 입력·지표 (plan.md §16)."""

from __future__ import annotations

import json
import math
from collections import Counter, defaultdict, deque
from pathlib import Path

import chess
import torch

ROOT = Path(__file__).parent
DATA = ROOT / "data"


# ── 데이터 ────────────────────────────────────────────────────────────────
def load_games() -> dict[str, dict]:
    with (DATA / "games.jsonl").open(encoding="utf-8") as fp:
        return {g["game_id"]: g for g in map(json.loads, fp)}


def load_positions(splits: tuple[str, ...] | None = None) -> list[dict]:
    with (DATA / "positions.jsonl").open(encoding="utf-8") as fp:
        rows = [json.loads(line) for line in fp]
    return [p for p in rows if splits is None or p["split"] in splits]


def history_boards(moves: list[str], ply: int, n: int) -> list[chess.Board]:
    """ply번째 수 직전 국면까지, 오래된 것부터 최대 n개 국면."""
    board = chess.Board()
    boards: deque[chess.Board] = deque([board.copy(stack=False)], maxlen=n)
    for mv in moves[:ply]:
        board.push_uci(mv)
        boards.append(board.copy(stack=False))
    return list(boards)


# ── 지표 ──────────────────────────────────────────────────────────────────
def phase(ply: int) -> str:
    return "opening(<20)" if ply < 20 else "middle(20-59)" if ply < 60 else "late(60+)"


class Scorer:
    """국면마다 합법 수 확률 분포를 받아 top-1/top-3/NLL을 누적한다."""

    def __init__(self) -> None:
        self.rows: list[tuple[str, bool, bool, float]] = []

    def add(self, probs: dict[str, float], actual: str, ply: int) -> None:
        ranked = sorted(probs, key=probs.get, reverse=True)
        p = max(probs.get(actual, 0.0), 1e-9)
        self.rows.append((phase(ply), ranked[0] == actual, actual in ranked[:3], -math.log(p)))

    def result(self) -> dict:
        def agg(rows):
            n = len(rows)
            if n == 0:
                return {"n": 0}
            return {
                "n": n,
                "top1": round(sum(r[1] for r in rows) / n, 4),
                "top3": round(sum(r[2] for r in rows) / n, 4),
                "nll": round(sum(r[3] for r in rows) / n, 4),
            }

        out = agg(self.rows)
        by_phase = defaultdict(list)
        for r in self.rows:
            by_phase[r[0]].append(r)
        out["by_phase"] = {k: agg(v) for k, v in sorted(by_phase.items())}
        return out


# ── 오프닝 북 ─────────────────────────────────────────────────────────────
def build_book(positions: list[dict], min_count: int = 2) -> dict[str, dict[str, float]]:
    counts: dict[str, Counter] = defaultdict(Counter)
    for p in positions:
        counts[p["key"]][p["move"]] += 1
    book = {}
    for key, c in counts.items():
        total = sum(c.values())
        if total >= min_count:
            book[key] = {m: k / total for m, k in c.items()}
    return book


# ── Maia-3 ────────────────────────────────────────────────────────────────
def _elo_tensor(elo, n: int) -> torch.Tensor:
    if isinstance(elo, (int, float)):
        return torch.full((n,), int(elo), dtype=torch.long)
    return torch.as_tensor(elo, dtype=torch.long)


class Maia3:
    def __init__(self, name: str = "maia3-5m") -> None:
        from maia3.model_registry import resolve_checkpoint_path
        from maia3.uci import load_model, parse_args
        from maia3.utils import get_all_possible_moves

        cfg = parse_args(["--model", name, "--device", "cpu", "--no-use-amp"])
        cfg.checkpoint_path = resolve_checkpoint_path(
            cfg.model_spec,
            checkpoint_filename=None,
            cache_dir=None,
            revision=None,
            local_files_only=False,
            force_download=False,
            token=None,
        )
        self.cfg = cfg
        self.model = load_model(cfg)
        self.all_moves = get_all_possible_moves()
        self.move_index = {m: i for i, m in enumerate(self.all_moves)}

    def encode(self, boards: list[chess.Board], real_history: bool) -> torch.Tensor:
        from maia3.dataset import get_historical_tokens, tokenize_board

        hist = boards if real_history else boards[-1:]
        tokens = deque((tokenize_board(b) for b in hist), maxlen=self.cfg.history)
        return get_historical_tokens(tokens, self.cfg, 0.0, 0.0, 0.0, 0.0)

    def legal(self, board: chess.Board) -> list[tuple[str, int]]:
        """(원래 UCI, 모델 인덱스) 목록. 흑 차례면 모델 좌표는 뒤집힌다."""
        from maia3.utils import mirror_move

        out = []
        for mv in board.legal_moves:
            u = mv.uci()
            key = u if board.turn == chess.WHITE else mirror_move(u)
            if key in self.move_index:
                out.append((u, self.move_index[key]))
        return out

    @torch.no_grad()
    def probs(self, tokens: torch.Tensor, legal: list[list[tuple[str, int]]], elo_self, elo_oppo):
        """tokens (B,64,D) → 국면별 {uci: p} (합법 수만 softmax)."""
        logits, _, _ = self.model(
            tokens, _elo_tensor(elo_self, len(tokens)), _elo_tensor(elo_oppo, len(tokens))
        )
        out = []
        for i, moves in enumerate(legal):
            idx = torch.tensor([j for _, j in moves])
            p = torch.softmax(logits[i, idx].float(), dim=-1).tolist()
            out.append({u: q for (u, _), q in zip(moves, p)})
        return out
