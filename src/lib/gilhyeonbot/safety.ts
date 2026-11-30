// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇 퀸 헌납 판정 (plan.md §17.7). ml/gilhyeonbot/analyze_strength.py의 queen_hung()과 같은 규칙이며
// tests/unit/gilhyeonbot-safety.test.mjs가 Python 결과와 비교한다. 라이선스: ml/gilhyeonbot/LICENSE

import { Chess, type Square } from "chess.js";

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

/**
 * 수를 둔 직후 내 퀸이 공짜로 잡히는가: 상대가 합법적으로 퀸을 잡을 수 있고,
 * (a) 퀸보다 싼 기물로 잡거나 (b) 퀸을 지키는 내 기물이 없으면 헌납. 상대 퀸을 잡는 수(교환)는 제외.
 */
export function isQueenHang(before: Chess, uci: string): boolean {
  const target = before.get(uci.slice(2, 4) as Square);
  if (target && target.type === "q" && target.color !== before.turn()) return false;
  const mover = before.turn();
  const after = new Chess(before.fen());
  try {
    after.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return false;
  }
  const replies = after.moves({ verbose: true });
  for (const row of after.board()) {
    for (const p of row) {
      if (!p || p.type !== "q" || p.color !== mover) continue;
      const attackers = replies.filter((m) => m.to === p.square);
      if (attackers.length === 0) continue;
      const cheapest = Math.min(...attackers.map((m) => VALUE[m.piece]));
      if (cheapest < 9 || !after.isAttacked(p.square, mover)) return true;
    }
  }
  return false;
}

/** 현재 국면(fen)의 합법 수 중 퀸을 헌납하는 수들. */
export function queenHangingMoves(fen: string, legal: readonly string[]): Set<string> {
  const before = new Chess(fen);
  return new Set(legal.filter((uci) => isQueenHang(before, uci)));
}
