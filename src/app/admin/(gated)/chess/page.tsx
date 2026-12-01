import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { requireAdminPage } from "@/lib/admin/guard";
import { ChessRowActions } from "@/components/admin/chess-row-actions";
import { cursorFilter, decodeCursor, encodeCursor } from "@/lib/guestbook/cursor";
import {
  type GameResult,
  RESULT_LABEL,
  TERMINATION_LABEL,
  type Termination,
  pgnFromMoves,
} from "@/lib/gilhyeonbot/record";

const LEVEL_NAMES: Record<number, string> = {
  1: "평소의 길현",
  2: "각성한 길현",
  3: "죽음을 각오한 길현",
};
const FILTERS = [
  { key: "all", label: "전체" },
  { key: "wins", label: "사람 승" },
  { key: "hidden", label: "숨김" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];
const PAGE = 50;

type Row = {
  id: string;
  user_id: string;
  level: number;
  player_color: "w" | "b";
  result: GameResult;
  termination: Termination;
  plies: number;
  moves: string;
  is_hidden: boolean;
  created_at: string;
};

const timeFmt = new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Seoul",
});

function hrefFor(filter: Filter, level: number | null, cursor?: string) {
  const p = new URLSearchParams();
  if (filter !== "all") p.set("status", filter);
  if (level) p.set("level", String(level));
  if (cursor) p.set("cursor", cursor);
  const s = p.toString();
  return s ? `/admin/chess?${s}` : "/admin/chess";
}

/** 길현봇 대국 관리 (plan.md §17 C9): 전체 대국, 기보, 숨김(위조 의심), 차단 */
export default async function AdminChessPage({ searchParams }: PageProps<"/admin/chess">) {
  const sp = await searchParams;
  const filter = (FILTERS.some((f) => f.key === sp.status) ? sp.status : "all") as Filter;
  const levelParam = Number(sp.level);
  const level = [1, 2, 3].includes(levelParam) ? levelParam : null;
  const cursor = decodeCursor(typeof sp.cursor === "string" ? sp.cursor : null);
  const { supabase, user } = await requireAdminPage();

  let query = supabase
    .from("chess_games")
    .select("id,user_id,level,player_color,result,termination,plies,moves,is_hidden,created_at");
  if (filter === "wins") query = query.eq("result", "win");
  if (filter === "hidden") query = query.eq("is_hidden", true);
  if (level) query = query.eq("level", level);
  if (cursor) query = query.or(cursorFilter(cursor));
  const [{ data, error }, stats, blockedRes] = await Promise.all([
    query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE + 1),
    supabase.rpc("chess_public_stats"),
    supabase.rpc("admin_list_blocked"),
  ]);
  const rows = ((data ?? []) as Row[]).slice(0, PAGE);
  const next = data && data.length > PAGE ? encodeCursor(rows[PAGE - 1]) : null;
  const blockedIds = new Set(
    ((blockedRes.data ?? []) as { user_id: string }[]).map((b) => b.user_id),
  );

  const names = new Map<string, string>();
  if (rows.length) {
    const { data: players } = await supabase
      .from("chess_players")
      .select("user_id,display_name")
      .in("user_id", [...new Set(rows.map((r) => r.user_id))]);
    for (const p of (players ?? []) as { user_id: string; display_name: string }[])
      names.set(p.user_id, p.display_name);
  }
  const statRows = (stats.data ?? []) as {
    level: number;
    games: number;
    bot_wins: number;
    draws: number;
    human_wins: number;
  }[];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">체스</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          길현봇과 둔 대국이에요. 위조가 의심되는 대국을 숨기면 깬 사람 목록과 공개 통계에서
          빠져요(공개 통계는 최대 5분 늦게 반영).
        </p>
      </header>

      <ul className="grid gap-2 text-sm sm:grid-cols-3">
        {[1, 2, 3].map((id) => {
          const s = statRows.find((r) => Number(r.level) === id);
          return (
            <li key={id} className="card-surface px-4 py-3">
              <p className="font-medium">{LEVEL_NAMES[id]}</p>
              <p className="text-muted-foreground mt-1 tabular-nums">
                {Number(s?.games ?? 0)}판 · 봇 {Number(s?.bot_wins ?? 0)}승 {Number(s?.draws ?? 0)}
                무 {Number(s?.human_wins ?? 0)}패
              </p>
            </li>
          );
        })}
      </ul>

      <nav aria-label="체스 필터" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={hrefFor(f.key, level)}
            aria-current={filter === f.key ? "page" : undefined}
            className={`rounded-full px-3 py-1 text-sm ${filter === f.key ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60"}`}
          >
            {f.label}
          </Link>
        ))}
        <span className="text-muted-foreground px-1 py-1 text-sm">|</span>
        {[null, 1, 2, 3].map((id) => (
          <Link
            key={id ?? 0}
            href={hrefFor(filter, id)}
            aria-current={level === id ? "page" : undefined}
            className={`rounded-full px-3 py-1 text-sm ${level === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60"}`}
          >
            {id ? `${id}단계` : "모든 단계"}
          </Link>
        ))}
      </nav>

      {error ? (
        <p role="alert" className="border-coral bg-coral-soft rounded-xl border px-4 py-3 text-sm">
          {error.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground card-surface p-8 text-center text-sm">
          조건에 맞는 대국이 없어요.
        </p>
      ) : (
        <ul className="card-surface divide-y overflow-hidden" data-testid="admin-chess-list">
          {rows.map((r) => {
            const name = names.get(r.user_id) ?? "(이름 없음)";
            return (
              <li
                key={r.id}
                className="space-y-2 px-4 py-3"
                data-testid={`admin-chess-game-${r.id}`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground text-xs">
                    {timeFmt.format(new Date(r.created_at))}
                  </span>
                  <span>
                    {LEVEL_NAMES[r.level]} · {r.player_color === "w" ? "백" : "흑"} · 사람{" "}
                    <strong>{RESULT_LABEL[r.result]}</strong>{" "}
                    <span className="text-muted-foreground">
                      ({TERMINATION_LABEL[r.termination]}, {Math.ceil(r.plies / 2)}수)
                    </span>
                  </span>
                  {r.is_hidden && <Badge variant="secondary">숨김</Badge>}
                  {blockedIds.has(r.user_id) && <Badge variant="destructive">차단됨</Badge>}
                  {r.user_id === user.id && <Badge variant="outline">내 대국</Badge>}
                  <span className="ml-auto">
                    <ChessRowActions
                      id={r.id}
                      userId={r.user_id}
                      playerName={name}
                      hidden={r.is_hidden}
                      blocked={blockedIds.has(r.user_id)}
                      isSelf={r.user_id === user.id}
                      pgn={pgnFromMoves(r.moves, {
                        playerColor: r.player_color,
                        botName: `길현봇 (${LEVEL_NAMES[r.level]})`,
                        date: new Date(r.created_at),
                        result: r.result,
                      })}
                    />
                  </span>
                </div>
                <details className="text-xs">
                  <summary className="text-muted-foreground cursor-pointer">수순 보기</summary>
                  <p className="mt-1 font-mono break-words">{r.moves}</p>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {(cursor || next) && (
        <nav aria-label="대국 페이지" className="flex gap-4 text-sm">
          {cursor && (
            <Link href={hrefFor(filter, level)} className="underline">
              처음으로
            </Link>
          )}
          {next && (
            <Link href={hrefFor(filter, level, next)} className="underline">
              다음 대국
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
