// 길현봇 퀸 헌납 판정(plan.md §17.7): TS(chess.js)가 Python(python-chess) queen_hung과 같은 수를 고른다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Chess } from "chess.js";
import { queenHangingMoves } from "../../src/lib/gilhyeonbot/safety.ts";
import { indexLegalMoves } from "../../src/lib/gilhyeonbot/encode.ts";
import { samplingDistribution } from "../../src/lib/gilhyeonbot/policy.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const fixture = JSON.parse(
  await readFile(path.join(ROOT, "tests/fixtures/gilhyeonbot/safety.json"), "utf8"),
);
const legalOf = (fen) =>
  new Chess(fen).moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? ""));

test("퀸 헌납 수 집합이 Python과 같다 (204국면)", () => {
  assert.ok(fixture.positions.length >= 200);
  for (const p of fixture.positions) {
    const got = [...queenHangingMoves(p.fen, legalOf(p.fen))].sort();
    assert.deepEqual(got, p.hanging, p.fen);
  }
});

test("분포: 헌납 수는 확률 0, 남는 수가 없으면 헌납 아닌 최선 수, 전부 헌납이면 무시", () => {
  const fen = "4k3/8/8/8/8/2n5/8/Q3K3 w - - 0 1";
  const legal = indexLegalMoves(legalOf(fen), "w");
  const avoid = queenHangingMoves(fen, legalOf(fen));
  assert.ok(avoid.size > 0);
  const logits = new Float32Array(5000);
  // 헌납 수 하나에 거의 모든 확률을 몰아도 0이 된다
  const hang = legal.find((m) => avoid.has(m.uci));
  logits[hang.index] = 20;
  const base = { temperature: 1, minProb: 0.002, bookWeight: 0, bookMinCount: 2 };
  const d = samplingDistribution(logits, legal, base, undefined, avoid);
  assert.equal(d.get(hang.uci), 0);
  assert.ok(Math.abs([...d.values()].reduce((a, b) => a + b, 0) - 1) < 1e-9);
  // 최소 확률 컷과 겹쳐 남는 수가 없으면: 헌납 아닌 수 중 로짓 최선
  const safe = legal.find((m) => !avoid.has(m.uci));
  logits[safe.index] = 1;
  const cut = samplingDistribution(logits, legal, { ...base, minProb: 0.5 }, undefined, avoid);
  assert.equal(cut.get(safe.uci), 1);
  // 온도 0: 헌납 아닌 최선 수
  const greedy = samplingDistribution(logits, legal, { ...base, temperature: 0 }, undefined, avoid);
  assert.equal(greedy.get(safe.uci), 1);
  // 전부 헌납이면 제외하지 않는다
  const all = new Set(legal.map((m) => m.uci));
  assert.equal(samplingDistribution(logits, legal, base, undefined, all).get(hang.uci) > 0.9, true);
});
