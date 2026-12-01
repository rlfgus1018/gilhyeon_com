-- 0006_chess_records.sql — 길현봇 전적 화면 (plan.md §17 C9)
-- 공개 통계(합계만, 누구나), 깬 사람 목록(로그인 사용자만), 목록 노출 설정(본인), 관리자 숨김.
-- 내 전적 읽기·삭제는 0005의 RLS(본인 행)로 이미 가능하다.

-- 1. 공개 통계: 난이도별 판수·결과 합계. 숨긴 대국 제외. 개인 정보 없음.
create or replace function public.chess_public_stats()
returns table (level smallint, games bigint, bot_wins bigint, draws bigint, human_wins bigint)
language sql stable security definer set search_path = ''
as $$
  select g.level,
         count(*),
         count(*) filter (where g.result = 'loss'),
         count(*) filter (where g.result = 'draw'),
         count(*) filter (where g.result = 'win')
  from public.chess_games g
  where g.is_hidden = false
  group by g.level
  order by g.level;
$$;
revoke execute on function public.chess_public_stats() from public;
grant  execute on function public.chess_public_stats() to anon, authenticated;

-- 2. 깬 사람 목록: 난이도별로 처음 이긴 날짜순. 로그인 사용자만.
--    제외: 숨긴 대국, 목록에서 숨기기를 켠 사람, 차단 사용자. 난이도별 최대 200명.
create or replace function public.chess_clears()
returns table (level smallint, display_name text, avatar_url text, first_win_at timestamptz,
               is_me boolean, total bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;
  return query
    with firsts as (
      select g.level, g.user_id, min(g.created_at) as first_win_at
      from public.chess_games g
      where g.result = 'win' and g.is_hidden = false
      group by g.level, g.user_id
    ), visible as (
      select f.level, p.display_name, p.avatar_url, f.first_win_at, f.user_id = v_uid as is_me,
             count(*) over (partition by f.level) as total,
             row_number() over (partition by f.level order by f.first_win_at, f.user_id) as rn
      from firsts f
      join public.chess_players p on p.user_id = f.user_id
      where p.show_in_clears
        and not exists (select 1 from private.blocked_users b where b.user_id = f.user_id)
    )
    select v.level, v.display_name, v.avatar_url, v.first_win_at, v.is_me, v.total
    from visible v where v.rn <= 200
    order by v.level, v.first_win_at;
end $$;
revoke execute on function public.chess_clears() from public, anon;
grant  execute on function public.chess_clears() to authenticated;

-- 3. 목록에서 내 이름 숨기기/보이기 (본인). 아직 저장한 대국이 없으면 바꿀 행이 없어 false.
create or replace function public.chess_set_show_in_clears(p_show boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_show is null then raise exception 'INVALID_INPUT'; end if;
  update public.chess_players p set show_in_clears = p_show, updated_at = now()
    where p.user_id = v_uid;
  return found;
end $$;
revoke execute on function public.chess_set_show_in_clears(boolean) from public, anon;
grant  execute on function public.chess_set_show_in_clears(boolean) to authenticated;

-- 4. 관리자: 대국 숨김/복원 (위조 의심 대응). 테이블 UPDATE 권한 없이 RPC로만.
create or replace function public.chess_set_hidden(p_id uuid, p_hidden boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  update public.chess_games g set is_hidden = p_hidden where g.id = p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
end $$;
revoke execute on function public.chess_set_hidden(uuid, boolean) from public, anon;
grant  execute on function public.chess_set_hidden(uuid, boolean) to authenticated;
