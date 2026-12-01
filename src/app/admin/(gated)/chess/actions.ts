"use server";

import { requireAdminAction } from "@/lib/admin/guard";
import { isUuid } from "@/lib/guestbook/cursor";

/**
 * 길현봇 대국 숨김/복원 (plan.md §17 C9). 위조가 의심되는 승리를 깬 사람 목록·공개 통계에서 뺀다.
 * 권한은 requireAdminAction + RPC 내부 is_admin()으로 이중 확인한다. 사용자 차단은 방명록과 같은 admin_block_user.
 */
export async function setChessGameHidden(
  id: string,
  hidden: boolean,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const auth = await requireAdminAction();
  if (!auth.ok) return { ok: false, message: "권한이 없거나 로그인이 만료됐어요." };
  if (!isUuid(id) || typeof hidden !== "boolean")
    return { ok: false, message: "잘못된 요청이에요." };
  const { error } = await auth.ctx.supabase.rpc("chess_set_hidden", { p_id: id, p_hidden: hidden });
  if (error)
    return {
      ok: false,
      message: /NOT_FOUND/.test(error.message) ? "대국이 없어요." : "바꾸지 못했어요.",
    };
  return { ok: true };
}
