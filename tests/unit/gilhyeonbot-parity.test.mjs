// 길현봇 C4 정합성: Python(ml/gilhyeonbot/export.py)이 만든 기대값과 TS 인코딩·onnxruntime-web 추론 비교
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Chess } from "chess.js";
import * as ort from "onnxruntime-web";
import {
  ALL_MOVES,
  TOKEN_DIM,
  encodeHistory,
  indexLegalMoves,
  legalSoftmax,
  positionKey,
} from "../../src/lib/gilhyeonbot/encode.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const fixture = JSON.parse(
  await readFile(path.join(ROOT, "tests/fixtures/gilhyeonbot/parity.json"), "utf8"),
);
const meta = JSON.parse(
  await readFile(path.join(ROOT, "public/models/gilhyeonbot/v1/meta.json"), "utf8"),
);

function replay(moves) {
  const chess = new Chess();
  const fens = [chess.fen()];
  for (const uci of moves) {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    fens.push(chess.fen());
  }
  return { chess, fens };
}

function legalOf(chess) {
  const ucis = chess.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? ""));
  return indexLegalMoves(ucis, chess.turn());
}

test("규격: 메타·픽스처·TS 상수가 같다", () => {
  assert.equal(ALL_MOVES.length, fixture.numMoves);
  assert.equal(ALL_MOVES.length, meta.numMoves);
  assert.equal(TOKEN_DIM, fixture.tokenDim);
  assert.equal(TOKEN_DIM, meta.tokenDim);
  assert.equal(new Set(ALL_MOVES).size, ALL_MOVES.length);
});

test("국면 키·합법 수 인덱스가 python-chess와 같다 (앙파상·승격·캐슬링 포함)", () => {
  for (const p of fixture.positions) {
    const { chess } = replay(p.moves);
    assert.equal(positionKey(chess.fen()), p.key, `키 불일치: ${p.fen}`);
    const legal = legalOf(chess);
    assert.equal(legal.length, p.legalCount, `합법 수 개수: ${p.fen}`);
    assert.deepEqual(
      legal.map((m) => m.index).sort((a, b) => a - b),
      p.legalIndices,
      `합법 수 인덱스: ${p.fen}`,
    );
  }
});

test("입력 텐서가 Maia-3 Python 인코딩과 같다", () => {
  const withTokens = fixture.positions.filter((p) => p.tokenNonzero);
  assert.ok(withTokens.length >= 5);
  for (const p of withTokens) {
    const x = encodeHistory(replay(p.moves).fens);
    const nonzero = [];
    for (let i = 0; i < x.length; i++) {
      if (x[i] !== 0) {
        assert.equal(x[i], 1);
        nonzero.push([Math.floor(i / TOKEN_DIM), i % TOKEN_DIM]);
      }
    }
    assert.deepEqual(nonzero, p.tokenNonzero, `텐서 불일치: ${p.fen}`);
  }
});

// int8 동적 양자화 연산(DynamicQuantizeLinear·MatMulInteger)은 네이티브와 wasm 커널 결과가 조금 다르다.
// fp32 모델로는 웹 ↔ Python 차이가 최대 3e-6이었고(인코딩·추론 경로는 정확), int8은 평균 0.003·최대 0.023
// (2026-11-26, plan.md §16.10). 그래서 최선 수는 전부 일치, 확률은 평균 0.01·최대 0.05 이내를 요구한다.
test("onnxruntime-web 추론이 Python onnxruntime과 같다 (최선 수 일치, 확률 평균 <0.01·최대 <0.05)", async () => {
  ort.env.wasm.numThreads = 1;
  const model = await readFile(path.join(ROOT, "public/models/gilhyeonbot/v1/model.onnx"));
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  const elo = new ort.Tensor("int64", BigInt64Array.from([BigInt(fixture.elo)]), [1]);
  let maxDiff = 0;
  let sumDiff = 0;
  let n = 0;
  for (const p of fixture.positions) {
    const { chess, fens } = replay(p.moves);
    const tokens = new ort.Tensor("float32", encodeHistory(fens), [1, 64, TOKEN_DIM]);
    const { logits } = await session.run({ tokens, self_elo: elo, oppo_elo: elo });
    const probs = legalSoftmax(logits.data, legalOf(chess));
    const ranked = [...probs].sort((a, b) => b[1] - a[1]);
    assert.equal(ranked[0][0], p.top[0][0], `최선 수 불일치: ${p.fen}`);
    for (const [uci, expected] of p.top) {
      const d = Math.abs(probs.get(uci) - expected);
      maxDiff = Math.max(maxDiff, d);
      sumDiff += d;
      n++;
    }
  }
  assert.ok(sumDiff / n < 0.01, `확률 평균 차이 ${sumDiff / n}`);
  assert.ok(maxDiff < 0.05, `확률 최대 차이 ${maxDiff}`);
  await session.release();
});

// C7 난이도: 같은 모델에 Elo만 바꿔 넣는다. 단계별 Elo에서도 웹 추론이 Python과 같아야 한다 (plan.md §17).
test("난이도별 Elo 입력에서도 onnxruntime-web이 Python과 같다", async () => {
  const levels = JSON.parse(
    await readFile(path.join(ROOT, "tests/fixtures/gilhyeonbot/levels.json"), "utf8"),
  );
  const policy = JSON.parse(
    await readFile(path.join(ROOT, "public/models/gilhyeonbot/v1/policy.json"), "utf8"),
  );
  assert.deepEqual(levels.levels, policy.levels, "픽스처와 배포 policy.json의 단계가 같다");
  ort.env.wasm.numThreads = 1;
  const model = await readFile(path.join(ROOT, "public/models/gilhyeonbot/v1/model.onnx"));
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  let maxDiff = 0;
  let sumDiff = 0;
  let n = 0;
  const bestByLevel = new Map();
  for (const p of levels.positions) {
    const { chess, fens } = replay(p.moves);
    const elo = new ort.Tensor("int64", BigInt64Array.from([BigInt(p.elo)]), [1]);
    const tokens = new ort.Tensor("float32", encodeHistory(fens), [1, 64, TOKEN_DIM]);
    const { logits } = await session.run({ tokens, self_elo: elo, oppo_elo: elo });
    const probs = legalSoftmax(logits.data, legalOf(chess));
    for (const [uci, expected] of p.top) {
      const d = Math.abs(probs.get(uci) - expected);
      maxDiff = Math.max(maxDiff, d);
      sumDiff += d;
      n++;
    }
    bestByLevel.set(`${p.level}:${p.fen}`, p.top[0][0]);
  }
  assert.ok(sumDiff / n < 0.01, `확률 평균 차이 ${sumDiff / n}`);
  assert.ok(maxDiff < 0.05, `확률 최대 차이 ${maxDiff}`);
  // Elo 입력이 실제로 결과를 바꾼다(1단계와 3단계의 최선 수가 다른 국면이 있다)
  const fens = [...new Set(levels.positions.map((p) => p.fen))];
  assert.ok(
    fens.some((f) => bestByLevel.get(`1:${f}`) !== bestByLevel.get(`3:${f}`)),
    "Elo를 바꿔도 최선 수가 전혀 안 바뀜",
  );
  await session.release();
});
