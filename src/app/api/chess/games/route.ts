import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { judgeGame, parseSubmission } from "@/lib/gilhyeonbot/record";

/**
 * 길현봇 전적 (plan.md §17 C8).
 * GET  : 로그인 여부와 표시 이름 — /chess는 정적 페이지라 세션은 여기서 묻는다.
 * POST : 끝난 대국 저장. 로그인(getUser) → 수 목록을 chess.js로 다시 두어 결과 판정 → service_role 전용 RPC.
 *        DB RPC를 사용자 JWT로 열면 수 목록을 검증할 수 없어 승리를 지어낼 수 있으므로 서버 경유만 허용한다.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

function pickString(meta: Record<string, unknown>, keys: string[]) {
  for (const k of keys) {
    const v = meta[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 40);
  }
  return null;
}

export async function GET() {
  const supabase = await createServerSupabase();
  if (!supabase) return json({ user: null, available: false });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json({ user: null, available: true });
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  return json({
    available: true,
    user: {
      name: pickString(meta, ["full_name", "name", "user_name", "preferred_username"]) ?? "방문자",
    },
  });
}

export async function POST(req: NextRequest) {
  // 다른 사이트에서 보낸 요청 거부(쿠키가 SameSite=Lax라도 한 번 더)
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return json({ error: "FORBIDDEN" }, 403);

  const body = await req.json().catch(() => null);
  const submission = parseSubmission(body);
  if (!submission) return json({ error: "INVALID_INPUT" }, 400);

  const supabase = await createServerSupabase();
  const admin = createAdminSupabase();
  if (!supabase || !admin) return json({ error: "UNAVAILABLE" }, 503);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json({ error: "AUTH_REQUIRED" }, 401);

  const judged = judgeGame(submission);
  if (!judged.ok) return json({ error: judged.error }, 422);
  const g = judged.game;

  const { data, error } = await admin.rpc("chess_record_game", {
    p_user: user.id,
    p_level: g.level,
    p_color: g.playerColor,
    p_result: g.result,
    p_termination: g.termination,
    p_moves: g.moves,
    p_plies: g.plies,
    p_model: g.modelVersion,
  });
  if (error) {
    const code = /USER_BLOCKED|RATE_LIMIT_MINUTE|RATE_LIMIT_DAY|AUTH_REQUIRED|INVALID_MOVES/.exec(
      error.message,
    )?.[0];
    const status =
      code === "USER_BLOCKED" ? 403 : code?.startsWith("RATE_LIMIT") ? 429 : code ? 400 : 500;
    if (!code) console.error("[chess] record failed", error.message);
    return json({ error: code ?? "DB" }, status);
  }
  return json({ ok: true, id: data as string, result: g.result, termination: g.termination });
}
