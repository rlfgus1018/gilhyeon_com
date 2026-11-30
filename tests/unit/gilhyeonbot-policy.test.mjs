// 길현봇 C5 수 선택 정책: 온도·최소 확률 컷·북 섞기·샘플링·생각 시간, 실제 모델 자가 대국
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Chess } from "chess.js";
import * as ort from "onnxruntime-web";
import {
  TOKEN_DIM,
  encodeHistory,
  indexLegalMoves,
  legalSoftmax,
  positionKey,
} from "../../src/lib/gilhyeonbot/encode.ts";
import {
  sampleMove,
  samplingDistribution,
  seededRandom,
  thinkDelayMs,
  levelsOf,
  resolveLevel,
} from "../../src/lib/gilhyeonbot/policy.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const V1 = path.join(ROOT, "public/models/gilhyeonbot/v1");
const policy = JSON.parse(await readFile(path.join(V1, "policy.json"), "utf8"));
const book = JSON.parse(await readFile(path.join(V1, "book.json"), "utf8"));

const legal = [
  { uci: "e2e4", index: 0 },
  { uci: "d2d4", index: 1 },
  { uci: "g1f3", index: 2 },
  { uci: "a2a3", index: 3 },
];
const logits = [2, 1, 0, -6];
const plain = { temperature: 1, minProb: 0, bookWeight: 0, bookMinCount: 2 };
const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);

test("policy.json 규격", () => {
  assert.equal(policy.version, "v1");
  assert.equal(policy.elo, 900);
  assert.ok(policy.temperature > 0);
  assert.ok(policy.minProb >= 0 && policy.minProb < 0.05);
  assert.ok(policy.bookWeight >= 0 && policy.bookWeight < 1);
  const buckets = Object.values(policy.thinkTime.buckets);
  assert.equal(buckets.length, 4);
  for (const b of buckets) {
    assert.equal(b.quantiles.length, 19);
    assert.deepEqual(
      b.quantiles,
      [...b.quantiles].sort((x, y) => x - y),
    );
  }
});

test("온도 1·컷 없음이면 합법 수 소프트맥스와 같다", () => {
  const d = samplingDistribution(logits, legal, plain);
  const ref = legalSoftmax(logits, legal);
  for (const [u, p] of ref) assert.ok(Math.abs(d.get(u) - p) < 1e-12);
});

test("온도가 낮으면 최선 수로 몰리고 높으면 평평해진다", () => {
  const cold = samplingDistribution(logits, legal, { ...plain, temperature: 0.5 });
  const hot = samplingDistribution(logits, legal, { ...plain, temperature: 2 });
  const base = samplingDistribution(logits, legal, plain);
  assert.ok(cold.get("e2e4") > base.get("e2e4"));
  assert.ok(hot.get("e2e4") < base.get("e2e4"));
  assert.ok(Math.abs(sum(cold) - 1) < 1e-12 && Math.abs(sum(hot) - 1) < 1e-12);
});

test("최소 확률 컷: 낮은 수는 0, 나머지는 재정규화, 최선 수는 항상 남는다", () => {
  const d = samplingDistribution(logits, legal, { ...plain, minProb: 0.01 });
  assert.equal(d.get("a2a3"), 0);
  assert.ok(Math.abs(sum(d) - 1) < 1e-12);
  const all = samplingDistribution(logits, legal, { ...plain, minProb: 0.99 });
  assert.equal(all.get("e2e4"), 1);
});

test("북 섞기: 북 국면이고 횟수가 기준 이상일 때만 섞는다", () => {
  const entry = { g1f3: 3, d2d4: 1 };
  const w = 0.5;
  const d = samplingDistribution(logits, legal, { ...plain, bookWeight: w }, entry);
  const m = legalSoftmax(logits, legal);
  assert.ok(Math.abs(d.get("g1f3") - ((1 - w) * m.get("g1f3") + w * 0.75)) < 1e-12);
  assert.ok(Math.abs(d.get("e2e4") - (1 - w) * m.get("e2e4")) < 1e-12);
  assert.ok(Math.abs(sum(d) - 1) < 1e-12);
  // 1회뿐인 국면은 섞지 않는다
  const once = samplingDistribution(logits, legal, { ...plain, bookWeight: w }, { g1f3: 1 });
  assert.ok(Math.abs(once.get("g1f3") - m.get("g1f3")) < 1e-12);
  // 비중 0이면 북이 있어도 모델 그대로
  const off = samplingDistribution(logits, legal, plain, entry);
  assert.ok(Math.abs(off.get("g1f3") - m.get("g1f3")) < 1e-12);
});

test("샘플링: 누적 확률 구간대로 뽑고, 빈도가 확률에 수렴한다", () => {
  const d = new Map([
    ["a", 0.5],
    ["b", 0],
    ["c", 0.3],
    ["d", 0.2],
  ]);
  assert.equal(
    sampleMove(d, () => 0),
    "a",
  );
  assert.equal(
    sampleMove(d, () => 0.49),
    "a",
  );
  assert.equal(
    sampleMove(d, () => 0.5),
    "c",
  );
  assert.equal(
    sampleMove(d, () => 0.85),
    "d",
  );
  assert.equal(
    sampleMove(d, () => 0.9999999999),
    "d",
  );
  const rand = seededRandom(1);
  const counts = { a: 0, b: 0, c: 0, d: 0 };
  for (let i = 0; i < 20000; i++) counts[sampleMove(d, rand)]++;
  assert.equal(counts.b, 0);
  assert.ok(Math.abs(counts.a / 20000 - 0.5) < 0.02);
  assert.ok(Math.abs(counts.c / 20000 - 0.3) < 0.02);
  assert.throws(() => sampleMove(new Map([["x", 0]])));
});

test("생각 시간: 수 번호 구간 분위수 × scale, [min, max]로 자른다", () => {
  const tt = policy.thinkTime;
  for (const n of [1, 10, 11, 20, 21, 40, 41, 120]) {
    for (const u of [0, 0.5, 0.999]) {
      const ms = thinkDelayMs(n, policy, () => u);
      assert.ok(ms >= tt.minSeconds * 1000 && ms <= tt.maxSeconds * 1000, `${n} ${u} → ${ms}`);
    }
  }
  const b = tt.buckets["11-20"];
  const expected =
    Math.min(tt.maxSeconds, Math.max(tt.minSeconds, b.quantiles[9] * tt.scale)) * 1000;
  assert.equal(
    thinkDelayMs(15, policy, () => 0.5),
    Math.round(expected),
  );
  // 41수 이후는 더 빨리 둔다(중앙값 기준)
  assert.ok(thinkDelayMs(50, policy, () => 0.5) <= thinkDelayMs(15, policy, () => 0.5));
});

test("실제 모델 자가 대국 40플라이: 모든 수가 합법이고 같은 시드면 같은 수순", async () => {
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(await readFile(path.join(V1, "model.onnx")), {
    executionProviders: ["wasm"],
  });
  const elo = new ort.Tensor("int64", BigInt64Array.from([BigInt(policy.elo)]), [1]);

  async function play(seed) {
    const rand = seededRandom(seed);
    const chess = new Chess();
    const fens = [chess.fen()];
    const moves = [];
    while (!chess.isGameOver() && moves.length < 40) {
      const legal = indexLegalMoves(
        chess.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? "")),
        chess.turn(),
      );
      assert.equal(legal.length, chess.moves().length);
      const tokens = new ort.Tensor("float32", encodeHistory(fens), [1, 64, TOKEN_DIM]);
      const out = await session.run({ tokens, self_elo: elo, oppo_elo: elo });
      const dist = samplingDistribution(
        out.logits.data,
        legal,
        policy,
        book[positionKey(chess.fen())],
      );
      const uci = sampleMove(dist, rand);
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      fens.push(chess.fen());
      moves.push(uci);
    }
    return moves;
  }

  const a = await play(7);
  assert.ok(a.length >= 10);
  assert.deepEqual(await play(7), a);
  await session.release();
});

test("난이도: policy.json 단계·기본값, 잘못 저장된 값은 기본 단계로", async () => {
  const policy = JSON.parse(
    await readFile(path.join(ROOT, "public/models/gilhyeonbot/v1/policy.json"), "utf8"),
  );
  const levels = levelsOf(policy);
  assert.deepEqual(
    levels.map((l) => l.name),
    ["평소의 길현", "각성한 길현", "죽음을 각오한 길현"],
  );
  assert.equal(levels[0].elo, policy.elo, "1단계는 진짜 나(C3 학습 Elo)");
  assert.ok(
    levels.every((l, i) => i === 0 || l.elo > levels[i - 1].elo),
    "단계가 오를수록 Elo 증가",
  );
  assert.equal(resolveLevel(policy, null).id, policy.defaultLevel);
  assert.equal(resolveLevel(policy, 99).id, policy.defaultLevel);
  assert.equal(resolveLevel(policy, 3).id, 3);
  // §17.7: 모든 단계 퀸 헌납 제외, 3단계는 낮은 온도(샘플링 실수 줄이기)
  assert.ok(levels.every((l) => l.avoidQueenHang === true));
  assert.equal(levels[2].temperature, 0.25);
  assert.equal(levels[0].temperature, undefined, "1단계 온도는 C5에서 정한 기본값(나다움)");
  // levels가 없는 예전 policy도 동작
  assert.deepEqual(levelsOf({ elo: 900 }), [{ id: 1, name: "평소의 길현", elo: 900 }]);
  assert.equal(resolveLevel({ elo: 900 }, 2).elo, 900);
});
