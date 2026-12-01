// 길현봇 C8 전적 판정: 서버가 수 목록을 다시 두어 결과를 정한다 (plan.md §17 C8)
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeGame, parseSubmission, pgnFromMoves } from "../../src/lib/gilhyeonbot/record.ts";

const base = { level: 2, playerColor: "w", resigned: false, modelVersion: "v1" };
const FOOLS_MATE = ["f2f3", "e7e5", "g2g4", "d8h4"]; // 흑 승

test("입력 모양: 잘못된 단계·색·수 형식·버전은 거부", () => {
  assert.ok(parseSubmission({ ...base, moves: ["e2e4", "e7e5"] }));
  for (const bad of [
    null,
    "x",
    { ...base, level: 4, moves: ["e2e4"] },
    { ...base, level: "2", moves: ["e2e4"] },
    { ...base, playerColor: "white", moves: ["e2e4"] },
    { ...base, resigned: "yes", moves: ["e2e4"] },
    { ...base, modelVersion: "latest", moves: ["e2e4"] },
    { ...base, moves: "e2e4 e7e5" },
    { ...base, moves: ["e2e4", "E7E5"] },
    { ...base, moves: ["e2e4", "e7e5; drop"] },
    { ...base, moves: Array(601).fill("e2e4") },
  ]) {
    assert.equal(parseSubmission(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test("체크메이트: 결과는 사람 색 기준으로 서버가 정한다", () => {
  const asBlack = judgeGame({ ...base, playerColor: "b", moves: FOOLS_MATE });
  assert.deepEqual(asBlack.ok && [asBlack.game.result, asBlack.game.termination], [
    "win",
    "checkmate",
  ]);
  const asWhite = judgeGame({ ...base, playerColor: "w", moves: FOOLS_MATE });
  assert.equal(asWhite.ok && asWhite.game.result, "loss");
  assert.equal(asWhite.ok && asWhite.game.moves, "f2f3 e7e5 g2g4 d8h4");
  assert.equal(asWhite.ok && asWhite.game.plies, 4);
});

test("기권: 끝나지 않은 판만, 결과는 패", () => {
  const r = judgeGame({ ...base, moves: ["e2e4", "e7e5"], resigned: true });
  assert.deepEqual(r.ok && [r.game.result, r.game.termination], ["loss", "resign"]);
  assert.deepEqual(judgeGame({ ...base, moves: ["e2e4", "e7e5"] }), {
    ok: false,
    error: "NOT_FINISHED",
  });
  assert.deepEqual(judgeGame({ ...base, moves: FOOLS_MATE, resigned: true }), {
    ok: false,
    error: "ALREADY_FINISHED",
  });
});

test("불법 수·끝난 뒤의 수·너무 짧은 판은 거부", () => {
  assert.deepEqual(judgeGame({ ...base, moves: ["e2e5", "e7e5"], resigned: true }), {
    ok: false,
    error: "ILLEGAL_MOVE",
  });
  // 상대 차례에 내 말을 두기
  assert.deepEqual(judgeGame({ ...base, moves: ["e2e4", "d2d4"], resigned: true }), {
    ok: false,
    error: "ILLEGAL_MOVE",
  });
  assert.deepEqual(judgeGame({ ...base, moves: [...FOOLS_MATE, "e1f2"] }), {
    ok: false,
    error: "ILLEGAL_MOVE",
  });
  assert.deepEqual(judgeGame({ ...base, moves: ["e2e4"], resigned: true }), {
    ok: false,
    error: "TOO_SHORT",
  });
});

test("무승부: 3회 반복·스테일메이트", () => {
  const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"];
  const rep = judgeGame({ ...base, moves: shuffle });
  assert.deepEqual(rep.ok && [rep.game.result, rep.game.termination], ["draw", "repetition"]);
  // 알려진 최단 스테일메이트(10수, Sam Loyd)
  const stale =
    "e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6".split(
      " ",
    );
  const st = judgeGame({ ...base, moves: stale });
  assert.deepEqual(st.ok && [st.game.result, st.game.termination], ["draw", "stalemate"]);
});

test("전적 PGN: 흑으로 이긴 대국의 선수와 결과를 복원한다", () => {
  const pgn = pgnFromMoves(FOOLS_MATE.join(" "), {
    playerColor: "b",
    botName: "길현봇",
    date: new Date("2026-12-01T09:00:00Z"),
    result: "win",
  });
  assert.match(pgn, /\[Date "2026\.12\.01"\]/);
  assert.match(pgn, /\[White "길현봇"\]/);
  assert.match(pgn, /\[Black "방문자"\]/);
  assert.match(pgn, /\[Result "0-1"\]/);
  assert.match(pgn, /1\. f3 e5 2\. g4 Qh4# 0-1$/);
});
