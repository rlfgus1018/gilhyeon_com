import { createClient, type Session } from "@supabase/supabase-js";
import postgres from "postgres";
import { loadLocalEnv } from "./env";

loadLocalEnv();

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const SECRET = process.env.SUPABASE_SECRET_KEY!;
const DB_URL = process.env.SUPABASE_DB_URL!;

export const e2eConfigured = Boolean(URL && ANON && SECRET && DB_URL);

const opts = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
};
export const anonClient = () => createClient(URL, ANON, opts);
export const adminClient = () => createClient(URL, SECRET, opts);
/** 사용자 JWT로 PostgREST를 직접 부르는 클라이언트(브라우저 밖에서 권한 경계 확인용) */
export const userClient = (accessToken: string) =>
  createClient(URL, ANON, {
    ...opts,
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });

/** @supabase/ssr 쿠키 인코딩: "base64-" + base64url(JSON(session)), 3180자 초과 시 name.0, name.1 … 조각 */
export function sessionToCookies(session: Session, domain: string) {
  const ref = new globalThis.URL(URL).hostname.split(".")[0];
  const name = `sb-${ref}-auth-token`;
  const encoded = "base64-" + Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
  const CHUNK = 3180;
  const values = encoded.length <= CHUNK ? [[name, encoded] as const] : [];
  if (!values.length) {
    for (let i = 0, n = 0; i < encoded.length; i += CHUNK, n++)
      values.push([`${name}.${n}`, encoded.slice(i, i + CHUNK)] as const);
  }
  return values.map(([n, v]) => ({
    name: n,
    value: v,
    domain,
    path: "/",
    httpOnly: false,
    secure: false,
    sameSite: "Lax" as const,
  }));
}

export type TestAdmin = {
  id: string;
  email: string;
  cookies: ReturnType<typeof sessionToCookies>;
  accessToken: string;
  cleanup: () => Promise<void>;
};

/** 임시 이메일/비밀번호 관리자: Auth Admin API로 생성 → private.admins 등록 → 비밀번호 로그인으로 세션 획득 */
export function createTestAdmin(baseURL: string): Promise<TestAdmin> {
  return createTestUser(baseURL, { admin: true });
}

/** 임시 사용자. admin=false면 일반 방문자(방명록 테스트용). 끝나면 cleanup()으로 흔적까지 지운다. */
export async function createTestUser(
  baseURL: string,
  opts: { admin: boolean },
): Promise<TestAdmin> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const email = `e2e-${opts.admin ? "admin" : "user"}-${stamp}@example.com`;
  const password = `E2e!${stamp}${Math.random().toString(36).slice(2)}`;
  const admin = adminClient();
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: opts.admin ? "E2E 관리자" : "E2E 방문자" },
  });
  if (created.error) throw created.error;
  const id = created.data.user.id;

  if (opts.admin) {
    const sql = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
    try {
      await sql`insert into private.admins (user_id, note) values (${id}, 'e2e') on conflict do nothing`;
    } finally {
      await sql.end();
    }
  }

  const signIn = await anonClient().auth.signInWithPassword({ email, password });
  if (signIn.error || !signIn.data.session) throw signIn.error ?? new Error("no session");
  const domain = new globalThis.URL(baseURL).hostname;

  return {
    id,
    email,
    cookies: sessionToCookies(signIn.data.session, domain),
    accessToken: signIn.data.session.access_token,
    cleanup: async () => {
      const db = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
      try {
        await db`delete from public.posts where slug like 'e2e-%'`;
        await db`delete from public.media where alt_default like 'e2e-%'`;
        // 방명록 흔적: 글은 사용자 삭제 시 cascade, FK 없는 이력·차단 행은 직접 지운다
        await db`delete from private.blocked_users where user_id = ${id} or blocked_by = ${id}`;
        await db`delete from private.guestbook_writes where user_id = ${id}`;
      } finally {
        await db.end();
      }
      await admin.auth.admin.deleteUser(id);
    },
  };
}
