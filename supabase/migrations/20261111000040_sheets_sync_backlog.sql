-- =============================================================================
-- 40 WHICH BOOKINGS STILL NEED WRITING TO THE SPREADSHEETS
--
-- Returns how many bookings are not 'synced', and the next ones to try:
--   p_first         a booking just saved, listed first if it needs writing
--   p_limit         how many others, the least tried and oldest first
--   p_max_failures  leave out a 'failed' booking tried this often (null: leave none out)
-- Reads only. For the server only (service role).
-- =============================================================================

create index bookings_sheets_unsynced_idx on public.bookings (sheets_sync_attempts, created_at)
  where sheets_sync_status <> 'synced';

create function public.sheets_sync_backlog(p_limit int, p_max_failures int default null, p_first uuid default null)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with eligible as (
    select b.id, b.sheets_sync_attempts as attempts, b.created_at
      from public.bookings b
     where b.sheets_sync_status <> 'synced'
       and (p_max_failures is null or b.sheets_sync_status <> 'failed' or b.sheets_sync_attempts < p_max_failures)
  ), picked as (
    select e.id, 0 as rank, e.attempts, e.created_at from eligible e where e.id = p_first
    union all
    (select e.id, 1, e.attempts, e.created_at from eligible e
      where e.id is distinct from p_first
      order by e.attempts, e.created_at, e.id
      limit greatest(coalesce(p_limit, 0), 0))
  )
  select jsonb_build_object(
    'waiting', (select count(*) from public.bookings where sheets_sync_status <> 'synced'),
    'ids', coalesce((select jsonb_agg(p.id order by p.rank, p.attempts, p.created_at, p.id) from picked p), '[]'::jsonb))
$$;

revoke all on function public.sheets_sync_backlog(int, int, uuid) from public, anon, authenticated;
grant execute on function public.sheets_sync_backlog(int, int, uuid) to service_role;
