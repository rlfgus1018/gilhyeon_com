// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇 브라우저 엔진 — 모델·정책을 내려받아 onnxruntime-web(wasm)으로 수를 고른다 (plan.md §16 C6).
// 클라이언트 컴포넌트에서만 쓴다. onnxruntime-web은 loadEngine() 안에서 동적으로 불러온다.
// 라이선스: ml/gilhyeonbot/LICENSE

import { HISTORY, TOKEN_DIM, encodeHistory, indexLegalMoves, positionKey } from "./encode";
import {
  type Book,
  type Level,
  type Policy,
  type Random,
  sampleMove,
  samplingDistribution,
} from "./policy";
import { queenHangingMoves } from "./safety";

export const MODEL_BASE = "/models/gilhyeonbot/v1";

type Meta = { version: string; elo: number; history: number; tokenDim: number; numMoves: number };

export type LoadProgress = { loaded: number; total: number | null };

export type BotMove = { uci: string; probability: number; inferenceMs: number };

export type Engine = {
  policy: Policy;
  /**
   * `fens`: 시작 국면부터 현재 국면까지. `legal`: 현재 국면의 합법 수(UCI).
   * `level`: 난이도 단계(Elo·온도·퀸 헌납 제외). 없으면 policy 기본값(진짜 나).
   */
  chooseMove(
    fens: readonly string[],
    legal: readonly string[],
    options?: { level?: Level | null; rand?: Random },
  ): Promise<BotMove>;
  dispose(): Promise<void>;
};

/** JSON은 같은 경로에서 바뀔 수 있다. 예전에 영구 캐시로 받아 둔 브라우저도 재검증하게 no-cache. */
async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, cache: "no-cache" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function fetchBytes(
  url: string,
  onProgress?: (p: LoadProgress) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  // 압축 전송이면 Content-Length가 실제 크기와 달라 진행률을 모른다
  const encoded = res.headers.get("content-encoding");
  const length = Number(res.headers.get("content-length"));
  const total = !encoded && length > 0 ? length : null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.({ loaded, total });
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function loadEngine(
  onProgress?: (p: LoadProgress) => void,
  signal?: AbortSignal,
): Promise<Engine> {
  const ort = await import("onnxruntime-web/wasm");
  // wasm은 번들러가 /_next/static/media에 내보낸 파일을 쓴다. 교차 출처 격리가 없으므로 단일 스레드.
  ort.env.wasm.numThreads = 1;

  const [meta, policy] = await Promise.all([
    fetchJson<Meta>(`${MODEL_BASE}/meta.json`, signal),
    fetchJson<Policy>(`${MODEL_BASE}/policy.json`, signal),
  ]);
  if (meta.tokenDim !== TOKEN_DIM || meta.history !== HISTORY) {
    throw new Error(`모델 규격이 코드와 다릅니다: ${JSON.stringify(meta)}`);
  }
  // 북 비중이 0이면 북을 내려받지 않는다 (plan.md §16.11)
  const [model, book] = await Promise.all([
    fetchBytes(`${MODEL_BASE}/model.onnx`, onProgress, signal),
    policy.bookWeight > 0
      ? fetchJson<Book>(`${MODEL_BASE}/book.json`, signal)
      : Promise.resolve({} as Book),
  ]);
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });

  return {
    policy,
    async chooseMove(fens, legal, { level, rand } = {}) {
      const elo = level?.elo ?? policy.elo;
      const current = fens[fens.length - 1];
      const turn = current.split(" ")[1] === "b" ? "b" : "w";
      const indexed = indexLegalMoves(legal, turn);
      if (indexed.length === 0) throw new Error("둘 수 있는 수가 없습니다");
      const t0 = performance.now();
      const tokens = new ort.Tensor("float32", encodeHistory(fens), [1, 64, TOKEN_DIM]);
      const eloTensor = new ort.Tensor("int64", BigInt64Array.from([BigInt(Math.round(elo))]), [1]);
      const out = await session.run({ tokens, self_elo: eloTensor, oppo_elo: eloTensor });
      const logits = out.logits.data as Float32Array;
      const avoid = level?.avoidQueenHang ? queenHangingMoves(current, legal) : undefined;
      const dist = samplingDistribution(
        logits,
        indexed,
        { ...policy, temperature: level?.temperature ?? policy.temperature },
        book[positionKey(current)],
        avoid,
      );
      const uci = sampleMove(dist, rand);
      return { uci, probability: dist.get(uci) ?? 0, inferenceMs: performance.now() - t0 };
    },
    async dispose() {
      await session.release();
    },
  };
}
