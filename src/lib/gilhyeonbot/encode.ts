// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇 입력 인코딩 — Maia-3(CSSLab/maia3, AGPL-3.0)의 tokenize_board·get_historical_tokens·
// get_all_possible_moves를 TypeScript로 옮긴 것. 라이선스: ml/gilhyeonbot/LICENSE (plan.md §16.6)
// Python과의 일치는 tests/unit/gilhyeonbot-parity.test.mjs가 확인한다.

/** 학습·내보내기 설정(public/models/gilhyeonbot/v1/meta.json)과 같아야 한다. */
export const HISTORY = 8;
export const PIECE_CHANNELS = 12;
export const TOKEN_DIM = HISTORY * PIECE_CHANNELS + 1; // 마지막 1칸은 생각 시간(clk_ponder) — 학습 때 0
export const SQUARES = 64;

const FILES = "abcdefgh";
const PIECE_INDEX: Record<string, number> = { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 };

function squareName(sq: number): string {
  return FILES[sq % 8] + String(Math.floor(sq / 8) + 1);
}

/** Maia-3 정책 출력 순서: 모든 (출발, 도착) 칸 쌍 4096개 + 7→8랭크 승격 256개 (q, r, b, n). */
export const ALL_MOVES: readonly string[] = (() => {
  const moves: string[] = [];
  for (let from = 0; from < 64; from++) {
    for (let to = 0; to < 64; to++) moves.push(squareName(from) + squareName(to));
  }
  for (const ff of FILES) {
    for (const tf of FILES) {
      for (const piece of "qrbn") moves.push(`${ff}7${tf}8${piece}`);
    }
  }
  return moves;
})();

export const MOVE_INDEX: ReadonlyMap<string, number> = new Map(ALL_MOVES.map((m, i) => [m, i]));

/** 흑 차례에는 판을 뒤집어 넣으므로 수도 랭크를 뒤집는다 (e7e5 → e2e4). */
export function mirrorMove(uci: string): string {
  const flip = (s: string) => s[0] + String(9 - Number(s[1]));
  return flip(uci.slice(0, 2)) + flip(uci.slice(2, 4)) + uci.slice(4);
}

/** 수 카운터를 뺀 FEN(기물·차례·캐슬링·앙파상) — 오프닝 북 키. */
export function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/**
 * 한 국면을 (64칸 × 12채널) 원-핫으로. 흑 차례면 python-chess `Board.mirror()`처럼
 * 위아래를 뒤집고 색을 바꿔, 둘 차례인 쪽이 항상 백으로 보이게 한다.
 */
export function tokenizeFen(fen: string): Uint8Array {
  const [placement, turn] = fen.split(" ");
  const out = new Uint8Array(SQUARES * PIECE_CHANNELS);
  const black = turn === "b";
  const ranks = placement.split("/");
  for (let r = 0; r < 8; r++) {
    const rank = 7 - r; // FEN은 8랭크부터
    let file = 0;
    for (const ch of ranks[r]) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
        continue;
      }
      const isWhite = ch === ch.toUpperCase();
      const sq = rank * 8 + file;
      const target = black ? sq ^ 56 : sq;
      const colorIsWhite = black ? !isWhite : isWhite;
      const channel = PIECE_INDEX[ch.toLowerCase()] + (colorIsWhite ? 0 : 6);
      out[target * PIECE_CHANNELS + channel] = 1;
      file++;
    }
  }
  return out;
}

/**
 * 모델 입력 (64 × TOKEN_DIM). `fens`는 시작 국면부터 현재 국면까지 순서대로.
 * 최근 HISTORY개만 쓰고, 모자라면 그중 가장 오래된 국면으로 앞을 채운다(Maia-3 추론 규칙).
 */
export function encodeHistory(fens: readonly string[]): Float32Array {
  if (fens.length === 0) throw new Error("국면이 없습니다");
  const recent = fens.slice(-HISTORY).map(tokenizeFen);
  while (recent.length < HISTORY) recent.unshift(recent[0]);
  const out = new Float32Array(SQUARES * TOKEN_DIM);
  for (let sq = 0; sq < SQUARES; sq++) {
    for (let h = 0; h < HISTORY; h++) {
      const src = recent[h];
      for (let c = 0; c < PIECE_CHANNELS; c++) {
        out[sq * TOKEN_DIM + h * PIECE_CHANNELS + c] = src[sq * PIECE_CHANNELS + c];
      }
    }
    // out[sq * TOKEN_DIM + TOKEN_DIM - 1] = 0  (clk_ponder)
  }
  return out;
}

export type LegalMove = { uci: string; index: number };

/** 합법 수(UCI)를 모델 출력 인덱스와 짝짓는다. 흑 차례면 뒤집힌 좌표로 찾는다. */
export function indexLegalMoves(ucis: readonly string[], turn: "w" | "b"): LegalMove[] {
  const out: LegalMove[] = [];
  for (const uci of ucis) {
    const index = MOVE_INDEX.get(turn === "w" ? uci : mirrorMove(uci));
    if (index !== undefined) out.push({ uci, index });
  }
  return out;
}

/** 합법 수 로짓만 남겨 소프트맥스. */
export function legalSoftmax(
  logits: ArrayLike<number>,
  legal: readonly LegalMove[],
): Map<string, number> {
  let max = -Infinity;
  for (const m of legal) max = Math.max(max, logits[m.index]);
  let sum = 0;
  const exps = legal.map((m) => {
    const e = Math.exp(logits[m.index] - max);
    sum += e;
    return e;
  });
  return new Map(legal.map((m, i) => [m.uci, exps[i] / sum]));
}
