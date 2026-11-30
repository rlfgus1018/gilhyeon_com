// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇 수 선택 정책 (plan.md §16 C5). 값은 ml/gilhyeonbot/tune_policy.py가 만든
// public/models/gilhyeonbot/v1/policy.json을 쓴다. 라이선스: ml/gilhyeonbot/LICENSE

import type { LegalMove } from "./encode";

export type ThinkBucket = { from: number; to: number | null; n: number; quantiles: number[] };

/**
 * 난이도 단계 (plan.md §17 C7·17.7): 같은 모델에 넣는 Elo, 그리고 선택적으로 온도 덮어쓰기(0이면 최선 수만)와
 * 퀸 헌납 수 제외.
 */
export type Level = {
  id: number;
  name: string;
  elo: number;
  temperature?: number;
  avoidQueenHang?: boolean;
};

export type Policy = {
  version: string;
  /** 1단계(진짜 나)의 Elo. levels가 없을 때의 기본값. */
  elo: number;
  levels?: Level[];
  defaultLevel?: number;
  /** 모델 로짓 온도. 1이면 모델 확률 그대로. */
  temperature: number;
  /** 북에 있는 국면에서 내 실제 빈도를 섞는 비중(0이면 북을 쓰지 않는다). */
  bookWeight: number;
  bookMinCount: number;
  /** 이보다 확률이 낮은 수는 뽑지 않는다(최선 수는 항상 남김). */
  minProb: number;
  thinkTime: {
    buckets: Record<string, ThinkBucket>;
    scale: number;
    minSeconds: number;
    maxSeconds: number;
  };
};

/** 국면 키 → { UCI: 내가 둔 횟수 } */
export type Book = Record<string, Record<string, number>>;

export type Random = () => number;

/** 최선 수 하나에 확률 1 (제외할 수가 있으면 그 밖에서 고른다). */
function oneHot(
  logits: ArrayLike<number>,
  legal: readonly LegalMove[],
  avoid?: ReadonlySet<string>,
): Map<string, number> {
  const allowed = avoid && legal.some((m) => !avoid.has(m.uci)) ? avoid : undefined;
  let best = -1;
  for (let i = 0; i < legal.length; i++) {
    if (allowed?.has(legal[i].uci)) continue;
    if (best < 0 || logits[legal[i].index] > logits[legal[best].index]) best = i;
  }
  return new Map(legal.map((m, i) => [m.uci, i === best ? 1 : 0]));
}

/**
 * 샘플링 분포: softmax(logits/T) → 최소 확률 컷·재정규화 → (북 국면이면) (1−w)·모델 + w·북 빈도
 * → (avoid가 있으면) 그 수들을 빼고 재정규화. 남는 수가 없으면 avoid 밖의 최선 수.
 * T ≤ 0이면 최선 수만 둔다. ml/gilhyeonbot/eval_vs_stockfish.py의 Bot.choose()와 같은 순서다.
 * avoid가 합법 수 전부면 무시한다(어차피 피할 수 없다).
 */
export function samplingDistribution(
  logits: ArrayLike<number>,
  legal: readonly LegalMove[],
  policy: Pick<Policy, "temperature" | "minProb" | "bookWeight" | "bookMinCount">,
  bookEntry?: Record<string, number>,
  avoid?: ReadonlySet<string>,
): Map<string, number> {
  if (legal.length === 0) return new Map();
  const t = policy.temperature;
  if (t <= 0) return oneHot(logits, legal, avoid);
  let max = -Infinity;
  for (const m of legal) max = Math.max(max, logits[m.index] / t);
  let q = legal.map((m) => Math.exp(logits[m.index] / t - max));
  let sum = q.reduce((a, b) => a + b, 0);
  q = q.map((v) => v / sum);

  if (policy.minProb > 0) {
    const best = q.indexOf(Math.max(...q));
    q = q.map((v, i) => (v >= policy.minProb || i === best ? v : 0));
    sum = q.reduce((a, b) => a + b, 0);
    q = q.map((v) => v / sum);
  }

  const w = policy.bookWeight;
  if (w > 0 && bookEntry) {
    const total = Object.values(bookEntry).reduce((a, b) => a + b, 0);
    if (total >= policy.bookMinCount) {
      q = q.map((v, i) => (1 - w) * v + (w * (bookEntry[legal[i].uci] ?? 0)) / total);
      // 북의 수가 모두 합법이면 합은 1. 혹시 아닌 경우를 대비해 다시 정규화한다.
      sum = q.reduce((a, b) => a + b, 0);
      q = q.map((v) => v / sum);
    }
  }

  if (avoid?.size && legal.some((m) => !avoid.has(m.uci))) {
    q = q.map((v, i) => (avoid.has(legal[i].uci) ? 0 : v));
    sum = q.reduce((a, b) => a + b, 0);
    if (sum <= 0) return oneHot(logits, legal, avoid);
    q = q.map((v) => v / sum);
  }
  return new Map(legal.map((m, i) => [m.uci, q[i]]));
}

/** policy.json의 단계 목록. 없으면 1단계 하나. */
export function levelsOf(policy: Pick<Policy, "elo" | "levels">): Level[] {
  return policy.levels?.length ? policy.levels : [{ id: 1, name: "평소의 길현", elo: policy.elo }];
}

/** 저장된 단계 번호가 유효하면 그 단계, 아니면 기본 단계(없으면 첫 단계). */
export function resolveLevel(
  policy: Pick<Policy, "elo" | "levels" | "defaultLevel">,
  id?: number | null,
): Level {
  const levels = levelsOf(policy);
  return (
    levels.find((l) => l.id === id) ?? levels.find((l) => l.id === policy.defaultLevel) ?? levels[0]
  );
}

/** 누적 확률로 한 수를 뽑는다. `rand`는 [0, 1). */
export function sampleMove(dist: ReadonlyMap<string, number>, rand: Random = Math.random): string {
  const u = rand();
  let acc = 0;
  let last = "";
  for (const [uci, p] of dist) {
    if (p <= 0) continue;
    acc += p;
    last = uci;
    if (u < acc) return uci;
  }
  if (!last) throw new Error("둘 수 있는 수가 없습니다");
  return last; // 부동소수 오차로 acc < 1인 경우
}

/**
 * 봇이 "생각하는" 시간(ms). 내 래피드 기보의 같은 수 번호 구간 소요 시간 분위수(5~95%)에서
 * 하나를 뽑아(선형 보간) scale을 곱하고 [minSeconds, maxSeconds]로 자른다.
 * `moveNumber`는 봇 자신의 수 번호(1부터).
 */
export function thinkDelayMs(
  moveNumber: number,
  policy: Pick<Policy, "thinkTime">,
  rand: Random = Math.random,
): number {
  const { buckets, scale, minSeconds, maxSeconds } = policy.thinkTime;
  const bucket =
    Object.values(buckets).find(
      (b) => moveNumber >= b.from && (b.to === null || moveNumber <= b.to),
    ) ?? Object.values(buckets).at(-1)!;
  const qs = bucket.quantiles;
  const pos = rand() * (qs.length - 1);
  const i = Math.floor(pos);
  const seconds = qs[i] + (qs[Math.min(i + 1, qs.length - 1)] - qs[i]) * (pos - i);
  return Math.round(Math.min(maxSeconds, Math.max(minSeconds, seconds * scale)) * 1000);
}

/** 재현 가능한 난수(테스트·디버그용). mulberry32 */
export function seededRandom(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
