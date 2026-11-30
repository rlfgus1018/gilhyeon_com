-- 0005_chess.sql — 길현봇 전적 저장 (plan.md §17 C8)
-- 쓰기는 /api/chess/games(서버가 로그인·수 목록을 chess.js로 검증) → service_role 전용 RPC 한 곳뿐.
-- 사용자 JWT로는 본인 기록 읽기·삭제만 가능하다(직접 insert로 승리를 지어내지 못하게).

-- 1. 대국 기록 ----------------------------------------------------------------------
create table if not exists public.chess_games (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  level         smallint not null check (level between 1 and 3),
  player_color  text not null check (player_color in ('w', 'b')),
  result        text not null check (result in ('win', 'draw', 'loss')),      -- 사람 기준
  termination   text not null check (termination in
                  ('checkmate', 'resign', 'stalemate', 'repetition', 'insufficient', 'fifty')),
  moves         text not null check (char_length(moves) between 9 and 4000
                  and moves ~ '^[a-h][1-8][a-h][1-8][qrbn]?( [a-h][1-8][a-h][1-8][qrbn]?)+$'),
  plies         smallint not null check (plies between 2 and 600),
  model_version text not null check (model_version ~ '^v[0-9]{1,3}$'),
  is_hidden     boolean not null default false,  -- 관리자 숨김(깬 사람 목록·통계에서 제외, C9)
  created_at    timestamptz not null default now(),
  constraint chess_games_result_matches check (
    (termination = 'checkmate' and result in ('win', 'loss'))
    or (termination = 'resign' and result = 'loss')
    or (termination in ('stalemate', 'repetition', 'insufficient', 'fifty') and result = 'draw')
  )
);
create index if not exists chess_games_user on public.chess_games (user_id, created_at desc);
create index if not exists chess_games_level_result on public.chess_games (level, result)
  where is_hidden = false;

alter table public.chess_games enable row level security;
revoke all on table public.chess_games from public, anon, authenticated;
grant select, delete on table public.chess_games to authenticated;   -- INSERT/UPDATE 권한 없음

drop policy if exists chess_games_select_own on public.chess_games;
create policy chess_games_select_own on public.chess_games for select to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());
drop policy if exists chess_games_delete_own on public.chess_games;
create policy chess_games_delete_own on public.chess_games for delete to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

-- 2. 플레이어 표시 정보·설정 (깬 사람 목록용, C9에서 읽음) ------------------------------
create table if not exists public.chess_players (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  display_name   text not null check (char_length(display_name) between 1 and 40),
  avatar_url     text,
  show_in_clears boolean not null default true,
  updated_at     timestamptz not null default now()
);
alter table public.chess_players enable row level security;
revoke all on table public.chess_players from public, anon, authenticated;
grant select on table public.chess_players to authenticated;           -- 쓰기는 RPC로만

drop policy if exists chess_players_select_own on public.chess_players;
create policy chess_players_select_own on public.chess_players for select to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

-- 3. 저장 이력 (작성 제한용, 사용자 접근 불가) --------------------------------------------
create table if not exists private.chess_writes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists chess_writes_user on private.chess_writes (user_id, created_at desc);

-- 4. 저장 RPC: service_role 전용. 호출 전 서버가 getUser()로 p_user를, chess.js로 수 목록·결과를 검증한다.
--    DB는 형식·일관성·차단·작성 제한을 다시 강제한다.
create or replace function public.chess_record_game(
  p_user uuid, p_level smallint, p_color text, p_result text, p_termination text,
  p_moves text, p_plies smallint, p_model text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ident  jsonb;
  v_name   text;
  v_avatar text;
  v_last   timestamptz;
  v_cnt    int;
  v_id     uuid;
begin
  if p_user is null or not exists (select 1 from auth.users u where u.id = p_user) then
    raise exception 'AUTH_REQUIRED';
  end if;
  if exists (select 1 from private.blocked_users b where b.user_id = p_user) then
    raise exception 'USER_BLOCKED';
  end if;
  if p_plies is null or p_moves is null
     or p_plies <> array_length(string_to_array(p_moves, ' '), 1) then
    raise exception 'INVALID_MOVES';
  end if;

  perform pg_advisory_xact_lock(hashtext('chess:' || p_user::text));
  select max(w.created_at) into v_last from private.chess_writes w where w.user_id = p_user;
  if v_last is not null and v_last > now() - interval '10 seconds' then
    raise exception 'RATE_LIMIT_MINUTE';
  end if;
  select count(*) into v_cnt from private.chess_writes w
    where w.user_id = p_user and w.created_at > now() - interval '24 hours';
  if v_cnt >= 200 then raise exception 'RATE_LIMIT_DAY'; end if;

  -- 표시용 스냅샷 (방명록과 같은 규칙)
  select i.identity_data into v_ident
    from auth.identities i where i.user_id = p_user
    order by i.last_sign_in_at desc nulls last limit 1;
  v_name := left(coalesce(
      nullif(btrim(v_ident->>'full_name'), ''),
      nullif(btrim(v_ident->>'name'), ''),
      nullif(btrim(v_ident->>'user_name'), ''),
      nullif(btrim(v_ident->>'preferred_username'), ''),
      '방문자'), 40);
  v_avatar := coalesce(v_ident->>'avatar_url', v_ident->>'picture');
  if v_avatar is null
     or v_avatar !~ '^https://(avatars\.githubusercontent\.com|lh[0-9]\.googleusercontent\.com)/' then
    v_avatar := null;
  end if;

  insert into public.chess_players (user_id, display_name, avatar_url)
    values (p_user, v_name, v_avatar)
    on conflict (user_id) do update
      set display_name = excluded.display_name, avatar_url = excluded.avatar_url, updated_at = now();

  insert into public.chess_games (user_id, level, player_color, result, termination, moves, plies, model_version)
    values (p_user, p_level, p_color, p_result, p_termination, p_moves, p_plies, p_model)
    returning public.chess_games.id into v_id;
  insert into private.chess_writes (user_id) values (p_user);
  return v_id;
end $$;
revoke execute on function public.chess_record_game(uuid, smallint, text, text, text, text, smallint, text)
  from public, anon, authenticated;
grant execute on function public.chess_record_game(uuid, smallint, text, text, text, text, smallint, text)
  to service_role;

-- 5. 매일 정리: 체스 저장 이력도 30일 뒤 삭제 (0001의 maintenance_daily에 한 줄 추가)
create or replace function public.maintenance_daily()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_hits int; v_rl int; v_writes int; v_chess int; v_runs int; v_result jsonb;
begin
  delete from private.view_hits   where day < (now() at time zone 'Asia/Seoul')::date - 2;
  get diagnostics v_hits = row_count;
  delete from private.rate_limits where window_start < now() - interval '1 day';
  get diagnostics v_rl = row_count;
  delete from private.guestbook_writes where created_at < now() - interval '30 days';
  get diagnostics v_writes = row_count;
  delete from private.chess_writes where created_at < now() - interval '30 days';
  get diagnostics v_chess = row_count;
  delete from private.cron_runs where ran_at < now() - interval '90 days';
  get diagnostics v_runs = row_count;
  v_result := jsonb_build_object('view_hits', v_hits, 'rate_limits', v_rl,
                                 'guestbook_writes', v_writes, 'chess_writes', v_chess,
                                 'cron_runs', v_runs);
  insert into private.cron_runs (job, ok, details) values ('daily', true, v_result);
  return v_result;
end $$;
revoke execute on function public.maintenance_daily() from public, anon, authenticated;
grant  execute on function public.maintenance_daily() to service_role;
