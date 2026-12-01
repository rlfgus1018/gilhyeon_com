import { NextResponse } from "next/server";
import { createPublicSupabase } from "@/lib/supabase/public";

/**
 * 길현봇 공개 통계 (plan.md §17 C9): 난이도별 판수·결과 합계만. 누구나, CDN 5분 캐시.
 * 개인 정보는 없고 DB 함수(chess_public_stats)가 숨긴 대국을 뺀다.
 */
export const dynamic = "force-dynamic";

export type ChessLevelStats = {
  level: number;
  games: number;
  botWins: number;
  draws: number;
  humanWins: number;
};

export async function GET() {
  const sb = createPublicSupabase();
  if (!sb) return NextResponse.json({ error: "UNAVAILABLE" }, { status: 503 });
  const { data, error } = await sb.rpc("chess_public_stats");
  if (error) {
    console.error("[chess] stats failed", error.message);
    return NextResponse.json(
      { error: "DB" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
  const rows = (data ?? []) as {
    level: number;
    games: number;
    bot_wins: number;
    draws: number;
    human_wins: number;
  }[];
  const levels: ChessLevelStats[] = rows.map((r) => ({
    level: Number(r.level),
    games: Number(r.games),
    botWins: Number(r.bot_wins),
    draws: Number(r.draws),
    humanWins: Number(r.human_wins),
  }));
  return NextResponse.json({ levels }, { headers: { "Cache-Control": "public, s-maxage=300" } });
}
