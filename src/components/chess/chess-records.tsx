"use client";

// 길현봇 전적 화면 (plan.md §17 C9): 공개 통계(누구나), 내 전적·깬 사람 목록(로그인 사용자).
// 내 전적은 브라우저 세션으로 RLS(본인 행)를 거쳐 읽고 지운다. 깬 사람 목록 RPC는 로그인 사용자만 실행 가능.

import { useEffect, useState } from "react";
import Image from "next/image";
import type { ChessLevelStats } from "@/app/api/chess/stats/route";
import { Button } from "@/components/ui/button";
import { createBrowserSupabase } from "@/lib/supabase/browser";
import type { Level } from "@/lib/gilhyeonbot/policy";
import {
  type GameResult,
  LEVEL_IDS,
  RESULT_LABEL,
  TERMINATION_LABEL,
  type Termination,
  pgnFromMoves,
} from "@/lib/gilhyeonbot/record";
import type { Account } from "./chess-account";

type Game = {
  id: string;
  level: number;
  player_color: "w" | "b";
  result: GameResult;
  termination: Termination;
  plies: number;
  moves: string;
  created_at: string;
};
type GameSummary = Pick<Game, "id" | "level" | "player_color" | "result">;
type Clear = {
  level: number;
  display_name: string;
  avatar_url: string | null;
  first_win_at: string;
  is_me: boolean;
  total: number;
};

const SUMMARY_BATCH = 500;
const PLAYER_COLORS = ["w", "b"] as const;
const dateFmt = new Intl.DateTimeFormat("ko-KR", {
  month: "short",
  day: "numeric",
  timeZone: "Asia/Seoul",
});
const AVATAR_RE = /^https:\/\/(avatars\.githubusercontent\.com|lh[0-9]\.googleusercontent\.com)\//;

function pct(n: number, d: number) {
  return d === 0 ? "–" : `${Math.round((n / d) * 100)}%`;
}

function useLevelName(levels: Level[] | null) {
  return (id: number) => levels?.find((l) => l.id === id)?.name ?? `${id}단계`;
}

function formatRecord(games: GameSummary[]) {
  const counts = { win: 0, draw: 0, loss: 0 };
  for (const game of games) counts[game.result]++;
  return `${games.length}판 · ${counts.win}승 ${counts.draw}무 ${counts.loss}패`;
}

async function loadGameSummaries(
  sb: ReturnType<typeof createBrowserSupabase>,
  userId: string,
  signal: AbortSignal,
) {
  const games: GameSummary[] = [];
  let cursor: string | undefined;
  for (;;) {
    const query = sb
      .from("chess_games")
      .select("id,level,player_color,result")
      .eq("user_id", userId);
    if (cursor) query.gt("id", cursor);
    const { data, error } = await query.order("id").limit(SUMMARY_BATCH).abortSignal(signal);
    if (error) throw error;
    const batch = data as GameSummary[];
    games.push(...batch);
    if (batch.length < SUMMARY_BATCH) return games;
    cursor = batch[batch.length - 1].id;
  }
}

export function ChessRecords({
  account,
  levels,
  refreshKey,
}: {
  account: Account;
  levels: Level[] | null;
  /** 대국을 저장할 때마다 늘어난다 → 다시 불러오기 */
  refreshKey: number;
}) {
  return (
    <section aria-labelledby="records-heading" className="space-y-8">
      <h2 id="records-heading" className="text-section font-bold">
        전적
      </h2>
      <PublicStats levels={levels} refreshKey={refreshKey} />
      {account.kind === "user" ? (
        <MyRecords levels={levels} refreshKey={refreshKey} />
      ) : account.kind === "anon" ? (
        <p className="text-aux text-muted-foreground">
          로그인하면 내 전적과 난이도별 &ldquo;깬 사람&rdquo; 목록을 볼 수 있어요.
        </p>
      ) : null}
    </section>
  );
}

function PublicStats({ levels, refreshKey }: { levels: Level[] | null; refreshKey: number }) {
  const [stats, setStats] = useState<ChessLevelStats[] | null>(null);
  const [failed, setFailed] = useState(false);
  const levelName = useLevelName(levels);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/chess/stats", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { levels: ChessLevelStats[] }) => {
        if (ac.signal.aborted) return;
        setStats(d.levels);
        setFailed(false);
      })
      .catch(() => {
        if (!ac.signal.aborted) setFailed(true);
      });
    return () => ac.abort();
  }, [refreshKey]);

  if (failed) return <p className="text-aux text-muted-foreground">통계를 불러오지 못했어요.</p>;
  if (!stats) return <p className="text-aux text-muted-foreground">통계를 불러오는 중이에요.</p>;

  return (
    <div className="space-y-2">
      <h3 className="text-item font-semibold">모두의 전적</h3>
      <div className="overflow-x-auto">
        <table data-testid="chess-stats" className="text-aux w-full min-w-[22rem] text-left">
          <thead className="text-muted-foreground">
            <tr className="border-border border-b">
              <th className="py-2 pr-3 font-normal">난이도</th>
              <th className="py-2 pr-3 font-normal">대국</th>
              <th className="py-2 pr-3 font-normal">길현봇 승률</th>
              <th className="py-2 pr-3 font-normal">무승부</th>
              <th className="py-2 font-normal">사람 승</th>
            </tr>
          </thead>
          <tbody>
            {LEVEL_IDS.map((id) => {
              const s = stats.find((x) => x.level === id);
              const games = s?.games ?? 0;
              return (
                <tr key={id} className="border-border border-b last:border-0">
                  <td className="py-2 pr-3 font-medium">{levelName(id)}</td>
                  <td className="py-2 pr-3 tabular-nums">{games}</td>
                  <td className="py-2 pr-3 tabular-nums">{pct(s?.botWins ?? 0, games)}</td>
                  <td className="py-2 pr-3 tabular-nums">{s?.draws ?? 0}</td>
                  <td className="py-2 tabular-nums">{s?.humanWins ?? 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-muted-foreground text-xs">
        로그인하고 끝까지 둔 대국만 세요. 몇 분 늦게 반영될 수 있어요.
      </p>
    </div>
  );
}

function MyRecords({ levels, refreshKey }: { levels: Level[] | null; refreshKey: number }) {
  const [games, setGames] = useState<Game[] | null>(null);
  const [summaries, setSummaries] = useState<GameSummary[]>([]);
  const [clears, setClears] = useState<Clear[] | null>(null);
  const [showMe, setShowMe] = useState<boolean | null>(null); // null = 아직 저장한 대국 없음
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const levelName = useLevelName(levels);

  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    (async () => {
      const sb = createBrowserSupabase();
      const {
        data: { user },
      } = await sb.auth.getUser();
      if (!user) throw new Error("AUTH");
      if (signal.aborted) return;
      // 관리자는 RLS상 모든 행을 읽을 수 있으므로 본인 것만 명시적으로 고른다
      const [g, c, p, allGames] = await Promise.all([
        sb
          .from("chess_games")
          .select("id,level,player_color,result,termination,plies,moves,created_at")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(10)
          .abortSignal(signal),
        sb.rpc("chess_clears").abortSignal(signal),
        sb
          .from("chess_players")
          .select("show_in_clears")
          .eq("user_id", user.id)
          .maybeSingle()
          .abortSignal(signal),
        loadGameSummaries(sb, user.id, signal),
      ]);
      if (g.error || c.error || p.error) throw new Error("DB");
      if (signal.aborted) return;
      setGames(g.data as Game[]);
      setSummaries(allGames);
      setClears(c.data as Clear[]);
      setShowMe(p.data ? (p.data as { show_in_clears: boolean }).show_in_clears : null);
      setError(null);
    })().catch(() => {
      if (!signal.aborted) setError("내 전적을 불러오지 못했어요. 새로고침해 보세요.");
    });
    return () => ac.abort();
  }, [refreshKey, reload]);

  const remove = async (id: string) => {
    setBusy(true);
    setActionError(null);
    const { error: e } = await createBrowserSupabase().from("chess_games").delete().eq("id", id);
    setBusy(false);
    setConfirmId(null);
    if (e) setActionError("기록을 지우지 못했어요.");
    else setReload((n) => n + 1);
  };

  const toggleShow = async () => {
    if (showMe === null) return;
    setBusy(true);
    setActionError(null);
    const { error: e } = await createBrowserSupabase().rpc("chess_set_show_in_clears", {
      p_show: !showMe,
    });
    setBusy(false);
    if (e) setActionError("설정을 바꾸지 못했어요.");
    else setReload((n) => n + 1);
  };

  const copy = async (g: Game) => {
    try {
      await navigator.clipboard.writeText(
        pgnFromMoves(g.moves, {
          playerColor: g.player_color,
          botName: `길현봇 (${levelName(g.level)})`,
          date: new Date(g.created_at),
          result: g.result,
        }),
      );
      setCopiedId(g.id);
    } catch {
      setCopiedId(null);
    }
  };

  if (error) return <p className="text-aux text-destructive">{error}</p>;
  if (!games || !clears)
    return <p className="text-aux text-muted-foreground">내 전적을 불러오는 중이에요.</p>;

  return (
    <>
      {actionError && (
        <p role="alert" className="text-aux text-destructive">
          {actionError}
        </p>
      )}
      <div className="space-y-3" data-testid="chess-my-records">
        <h3 className="text-item font-semibold">내 전적</h3>
        {games.length === 0 ? (
          <p className="text-aux text-muted-foreground">
            아직 저장된 대국이 없어요. 대국이 끝나면 여기에 쌓여요.
          </p>
        ) : (
          <>
            <ul className="text-aux grid gap-2 sm:grid-cols-3">
              {LEVEL_IDS.map((id) => {
                const rows = summaries.filter((g) => g.level === id);
                return (
                  <li key={id} className="card-surface px-4 py-3">
                    <p className="font-medium">{levelName(id)}</p>
                    <p className="text-muted-foreground mt-1 tabular-nums">{formatRecord(rows)}</p>
                    {PLAYER_COLORS.map((color) => (
                      <p key={color} className="text-muted-foreground text-xs tabular-nums">
                        {color === "w" ? "백" : "흑"}{" "}
                        {formatRecord(rows.filter((g) => g.player_color === color))}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ul>
            <ol className="border-border text-aux divide-border divide-y rounded-[var(--radius-card)] border">
              {games.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-muted-foreground w-14 shrink-0">
                    {dateFmt.format(new Date(g.created_at))}
                  </span>
                  <span className="min-w-0 flex-1">
                    {levelName(g.level)} · {g.player_color === "w" ? "백" : "흑"} ·{" "}
                    <span className={g.result === "win" ? "font-semibold" : undefined}>
                      {RESULT_LABEL[g.result]}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      ({TERMINATION_LABEL[g.termination]}, {Math.ceil(g.plies / 2)}수)
                    </span>
                  </span>
                  <span className="flex gap-1">
                    <Button variant="ghost" size="sm" onClick={() => copy(g)}>
                      {copiedId === g.id ? "복사됨" : "PGN"}
                    </Button>
                    {confirmId === g.id ? (
                      <>
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={busy}
                          onClick={() => remove(g.id)}
                        >
                          지우기
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setConfirmId(null)}>
                          취소
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`${dateFmt.format(new Date(g.created_at))} 대국 기록 삭제`}
                        onClick={() => setConfirmId(g.id)}
                      >
                        삭제
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ol>
            {summaries.length > 10 && (
              <p className="text-muted-foreground text-xs">최근 10판만 보여요.</p>
            )}
          </>
        )}
      </div>

      <div className="space-y-3" data-testid="chess-clears">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-item font-semibold">깬 사람</h3>
          {showMe !== null && (
            <Button variant="outline" size="sm" disabled={busy} onClick={toggleShow}>
              {showMe ? "목록에서 내 이름 숨기기" : "목록에 내 이름 보이기"}
            </Button>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          난이도마다 처음 이긴 순서예요. 로그인한 사람에게만 보여요.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {LEVEL_IDS.map((id) => {
            const rows = clears.filter((c) => c.level === id);
            const total = rows[0]?.total ?? 0;
            return (
              <div key={id} className="card-surface px-4 py-3" data-testid={`chess-clears-${id}`}>
                <p className="text-aux font-medium">
                  {levelName(id)}{" "}
                  <span className="text-muted-foreground font-normal">{total}명</span>
                </p>
                {rows.length === 0 ? (
                  <p className="text-muted-foreground mt-2 text-xs">아직 아무도 못 깼어요.</p>
                ) : (
                  <ol className="text-aux mt-2 max-h-56 space-y-1.5 overflow-y-auto">
                    {rows.map((c, i) => (
                      <li key={`${c.first_win_at}-${i}`} className="flex items-center gap-2">
                        <span className="text-muted-foreground w-5 shrink-0 text-right text-xs tabular-nums">
                          {i + 1}
                        </span>
                        {c.avatar_url && AVATAR_RE.test(c.avatar_url) ? (
                          <Image
                            src={c.avatar_url}
                            alt=""
                            width={20}
                            height={20}
                            className="size-5 rounded-full"
                          />
                        ) : (
                          <span aria-hidden className="bg-muted size-5 rounded-full" />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          {c.display_name}
                          {c.is_me && <span className="text-muted-foreground"> (나)</span>}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {dateFmt.format(new Date(c.first_win_at))}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
