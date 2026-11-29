// SPDX-License-Identifier: AGPL-3.0-only
// 길현봇과 체스 (plan.md §16 C6). 라이선스: ml/gilhyeonbot/LICENSE
import type { Metadata } from "next";
import { Container } from "@/components/layout/container";
import { PageHeader } from "@/components/layout/page-header";
import { ChessGameLoader } from "@/components/chess/chess-game-loader";
import { siteConfig } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "길현봇과 체스",
  description: "제 chess.com 기보 149판을 따라 하도록 학습한 봇과 체스를 둬 보세요.",
  alternates: { canonical: "/chess" },
};

const SOURCE = `${siteConfig.github}/gilhyeon_com/tree/master`;
const linkClass = "text-tone-ink underline underline-offset-2";

export default function ChessPage() {
  return (
    <Container className="space-y-12 py-12 sm:py-16">
      <PageHeader
        accent="mint"
        title="길현봇과 체스"
        lead="제 chess.com 기보로 학습한 봇이에요. 실력도 실수도 저(레이팅 400~600)와 비슷해요."
      />
      <ChessGameLoader />
      <section aria-labelledby="how" data-accent="mint" className="max-w-2xl space-y-4">
        <h2 id="how" className="text-section font-bold">
          어떻게 만들었나요
        </h2>
        <ul className="text-body list-disc space-y-2 pl-5">
          <li>
            chess.com에서 제가 둔 표준 체스 149판, 제 차례 4,529수를 모았어요(대부분 10분 래피드).
          </li>
          <li>
            사람이 둘 수를 예측하는 모델{" "}
            <a
              href="https://github.com/CSSLab/maia3"
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              Maia-3
            </a>
            (520만 파라미터)을 제 기보로 미세조정했어요.
          </li>
          <li>
            학습에 쓰지 않은 최근 22판에서 제가 실제로 둔 수를 1순위로 맞힌 비율은 51%예요. 봇은
            1순위만 두지 않고 확률대로 뽑기 때문에, 제가 둔 바로 그 수를 고를 확률은 39%예요.
          </li>
          <li>생각하는 시간도 제 기록에서 따왔어요. 다만 4배 빠르게, 최대 3초만 기다려요.</li>
          <li>
            모든 계산은 브라우저에서 해요. 처음에 모델(약 7MB)과 실행 엔진을 내려받고, 대국 기록은
            어디에도 저장하지 않아요.
          </li>
        </ul>
        <p className="text-aux text-muted-foreground">
          길현봇의 코드와 가중치는 Maia-3을 따라 AGPL-3.0으로 공개해요:{" "}
          <a
            href={`${SOURCE}/ml/gilhyeonbot`}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            학습 코드
          </a>
          ,{" "}
          <a
            href={`${SOURCE}/src/lib/gilhyeonbot`}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            브라우저 코드
          </a>
          ,{" "}
          <a
            href={`${SOURCE}/public/models/gilhyeonbot`}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            모델
          </a>
          .
        </p>
      </section>
    </Container>
  );
}
