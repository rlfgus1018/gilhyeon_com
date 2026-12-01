// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇 전적 판정 (plan.md §17 C8). 서버가 클라이언트가 보낸 수 목록을 처음부터 다시 두어
// 합법성·종료 사유·결과를 직접 정한다(클라이언트가 보낸 "결과"는 믿지 않는다). 라이선스: ml/gilhyeonbot/LICENSE

import { Chess } from "chess.js";

export type Termination =
  "checkmate" | "resign" | "stalemate" | "repetition" | "insufficient" | "fifty";
export type GameResult = "win" | "draw" | "loss";

export type GameSubmission = {
  level: number;
  playerColor: "w" | "b";
  moves: string[];
  /** 사람이 기권했는가. 종료되지 않은 판은 기권일 때만 저장한다. */
  resigned: boolean;
  modelVersion: string;
};

export type JudgedGame = {
  level: number;
  playerColor: "w" | "b";
  result: GameResult;
  termination: Termination;
  moves: string;
  plies: number;
  modelVersion: string;
};

export type JudgeError =
  "INVALID_INPUT" | "TOO_SHORT" | "ILLEGAL_MOVE" | "NOT_FINISHED" | "ALREADY_FINISHED";

export const MIN_PLIES = 2;
export const MAX_PLIES = 600;
export const LEVEL_IDS = [1, 2, 3] as const;
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** 입력 모양 검사(신뢰할 수 없는 JSON). 통과하면 GameSubmission. */
export function parseSubmission(body: unknown): GameSubmission | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!LEVEL_IDS.includes(b.level as (typeof LEVEL_IDS)[number])) return null;
  if (b.playerColor !== "w" && b.playerColor !== "b") return null;
  if (typeof b.resigned !== "boolean") return null;
  if (typeof b.modelVersion !== "string" || !/^v[0-9]{1,3}$/.test(b.modelVersion)) return null;
  if (!Array.isArray(b.moves) || b.moves.length > MAX_PLIES) return null;
  if (!b.moves.every((m) => typeof m === "string" && UCI.test(m))) return null;
  return {
    level: b.level as number,
    playerColor: b.playerColor,
    moves: b.moves as string[],
    resigned: b.resigned,
    modelVersion: b.modelVersion,
  };
}

/** 수 목록을 다시 두어 결과를 정한다. */
export function judgeGame(
  s: GameSubmission,
): { ok: true; game: JudgedGame } | { ok: false; error: JudgeError } {
  if (s.moves.length < MIN_PLIES) return { ok: false, error: "TOO_SHORT" };
  if (s.moves.length > MAX_PLIES) return { ok: false, error: "INVALID_INPUT" };
  const chess = new Chess();
  for (let i = 0; i < s.moves.length; i++) {
    // 끝난 판 뒤에 수가 더 붙어 있으면 거부
    if (chess.isGameOver()) return { ok: false, error: "ILLEGAL_MOVE" };
    const uci = s.moves[i];
    try {
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      return { ok: false, error: "ILLEGAL_MOVE" };
    }
  }

  let termination: Termination;
  let result: GameResult;
  if (chess.isCheckmate()) {
    termination = "checkmate";
    // 체크메이트당한 쪽이 지금 둘 차례
    result = chess.turn() === s.playerColor ? "loss" : "win";
  } else if (chess.isStalemate()) {
    termination = "stalemate";
    result = "draw";
  } else if (chess.isThreefoldRepetition()) {
    termination = "repetition";
    result = "draw";
  } else if (chess.isInsufficientMaterial()) {
    termination = "insufficient";
    result = "draw";
  } else if (chess.isDrawByFiftyMoves()) {
    termination = "fifty";
    result = "draw";
  } else if (s.resigned) {
    termination = "resign";
    result = "loss";
  } else {
    return { ok: false, error: "NOT_FINISHED" };
  }
  // 이미 끝난 판을 "기권"으로 보내면 모순 — 끝난 결과를 따르되 기권 표시는 거부한다
  if (s.resigned && termination !== "resign") return { ok: false, error: "ALREADY_FINISHED" };

  return {
    ok: true,
    game: {
      level: s.level,
      playerColor: s.playerColor,
      result,
      termination,
      moves: s.moves.join(" "),
      plies: s.moves.length,
      modelVersion: s.modelVersion,
    },
  };
}

export const RESULT_LABEL: Record<GameResult, string> = { win: "승", draw: "무", loss: "패" };
export const TERMINATION_LABEL: Record<Termination, string> = {
  checkmate: "체크메이트",
  resign: "기권",
  stalemate: "스테일메이트",
  repetition: "3회 반복",
  insufficient: "기물 부족",
  fifty: "50수 규칙",
};

/** 저장된 UCI 수순으로 PGN을 다시 만든다(내 전적·관리자 화면의 "PGN 복사"). */
export function pgnFromMoves(
  moves: string,
  info: { playerColor: "w" | "b"; botName: string; date: Date; result: GameResult },
): string {
  const chess = new Chess();
  for (const uci of moves.split(" ")) {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  }
  const humanScore = info.result === "win" ? 1 : info.result === "loss" ? 0 : 0.5;
  const white = info.playerColor === "w" ? humanScore : 1 - humanScore;
  chess.setHeader("Event", "gilhyeon.com 길현봇과 체스");
  chess.setHeader("Site", "https://gilhyeon.com/chess");
  chess.setHeader("Date", info.date.toISOString().slice(0, 10).replaceAll("-", "."));
  chess.setHeader("White", info.playerColor === "w" ? "방문자" : info.botName);
  chess.setHeader("Black", info.playerColor === "b" ? "방문자" : info.botName);
  chess.setHeader("Result", white === 1 ? "1-0" : white === 0 ? "0-1" : "1/2-1/2");
  return chess.pgn();
}
