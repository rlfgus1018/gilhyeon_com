"""퀸 헌납 판정 정합성 픽스처 (plan.md §17.7): Python queen_hung ↔ src/lib/gilhyeonbot/safety.ts

    python safety_fixture.py   # → tests/fixtures/gilhyeonbot/safety.json
내 기보 국면 중 헌납 수가 있는 국면 위주 + 없는 국면 일부 + 승격·앙파상 국면.
"""

from __future__ import annotations

import json
import random

import chess

from analyze_strength import queen_hung
from common import load_positions
from export import FIXTURES


def hanging(fen: str) -> list[str]:
    b = chess.Board(fen)
    out = []
    for mv in b.legal_moves:
        a = b.copy(stack=False)
        a.push(mv)
        if queen_hung(a, b.turn, mv, b):
            out.append(mv.uci())
    return sorted(out)


def main() -> None:
    random.seed(7)
    pos = load_positions()
    random.shuffle(pos)
    with_hang, without = [], []
    for p in pos:
        h = hanging(p["fen"])
        (with_hang if h else without).append({"fen": p["fen"], "hanging": h})
        if len(with_hang) >= 150 and len(without) >= 50:
            break
    extra = [
        "8/P7/8/8/8/8/5k2/K7 w - - 0 1",  # 승격(새 퀸)
        "4k3/8/8/3pP3/8/8/8/3QK3 w - d6 0 1",  # 앙파상 가능
        "4k3/8/8/8/8/2n5/8/Q3K3 w - - 0 1",  # 나이트가 퀸 근처
        "3qk3/8/8/8/8/8/8/3QK3 w - - 0 1",  # 퀸 교환
    ]
    items = with_hang[:150] + without[:50] + [{"fen": f, "hanging": hanging(f)} for f in extra]
    (FIXTURES / "safety.json").write_text(json.dumps({"positions": items}), encoding="utf-8")
    print(len(items), "positions,", sum(len(i["hanging"]) for i in items), "hanging moves")


if __name__ == "__main__":
    main()
