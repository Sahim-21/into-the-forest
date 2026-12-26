-- =============================================================================
-- 36 SHEET SYNC TRACKING (owner requirement)
--
-- Columns on bookings that say whether an outside copy of the booking (a spreadsheet, built later) is up to date.
-- Nothing syncs yet.
--   sheets_sync_status    'pending' (the copy is behind), 'synced', 'failed'
--   sheets_sync_attempts  tries since the booking last became 'pending'
--   last_synced_at        when the copy was last written; empty = never written
--
-- Bookings saved BEFORE this change are 'synced' with an empty last_synced_at, so a later retry never picks them up.
-- They are given that value by the column's first default: no row is updated, so no version, "last changed" time or
-- history entry changes.
--
-- A cancellation uses the same columns: the copy holds the booking's present state, so cancelling (or marking no-show)
-- only makes it behind again. The trigger below does that.
-- =============================================================================

alter table public.bookings
  add column sheets_sync_status   text        not null default 'synced',
  add column sheets_sync_attempts integer     not null default 0,
  add column last_synced_at       timestamptz;

-- from now on a new booking starts behind
alter table public.bookings alter column sheets_sync_status set default 'pending';

alter table public.bookings
  add constraint bookings_sheets_sync_status   check (sheets_sync_status in ('pending', 'synced', 'failed')),
  add constraint bookings_sheets_sync_attempts check (sheets_sync_attempts >= 0);

create function public.reset_sheets_sync()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.sheets_sync_status   := 'pending';
  new.sheets_sync_attempts := 0;
  return new;
end
$$;
revoke all on function public.reset_sheets_sync() from public, anon, authenticated;

create trigger trg_25_reset_sheets_sync before update of status on public.bookings
  for each row when (new.status is distinct from old.status and new.status in ('cancelled', 'no_show'))
  execute function public.reset_sheets_sync();
