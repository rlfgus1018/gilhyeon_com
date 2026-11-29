import { OG_CONTENT_TYPE, OG_SIZE, renderOgCard } from "@/lib/og/card";

/** /chess OG 카드 — 빌드 시 1회 생성. */
export const alt = "길현봇과 체스";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function Image() {
  return renderOgCard({
    tone: "mint",
    kicker: "길현봇",
    title: "길현봇과 체스",
    description: "제 chess.com 기보 149판을 따라 하도록 학습한 봇과 체스를 둬 보세요.",
  });
}
