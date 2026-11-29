"use client";

import dynamic from "next/dynamic";

/** 체스판·엔진은 브라우저 전용이라 서버 렌더링하지 않는다 (ssr:false는 클라이언트 컴포넌트에서만 가능). */
const ChessGame = dynamic(() => import("./chess-game").then((m) => m.ChessGame), {
  ssr: false,
  loading: () => (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,560px)_minmax(0,1fr)] lg:gap-10">
      <div className="bg-muted border-border aspect-square w-full rounded-[var(--radius-card)] border" />
      <p className="text-item text-muted-foreground font-semibold">체스판을 준비하고 있어요.</p>
    </div>
  ),
});

export function ChessGameLoader() {
  return <ChessGame />;
}
