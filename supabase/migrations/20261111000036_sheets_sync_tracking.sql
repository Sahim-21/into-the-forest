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
-- A cancellation uses the same columns: the copy holds the booking's present state, so a change only makes it behind
-- again. The trigger below does that when a booking is cancelled or marked no-show, when its days or stay type are
-- edited (which also moves its unit), and when the guest name or mobile on the booking changes.
-- Editing a guest's own record does not: a booking keeps the name and mobile it was saved with.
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

create trigger trg_25_reset_sheets_sync
  before update of status, check_in_at, check_out_at, stay_type_id, guest_name, guest_mobile on public.bookings
  for each row when (
       (new.status is distinct from old.status and new.status in ('cancelled', 'no_show'))
    or (new.check_in_at  at time zone 'Asia/Kolkata')::date is distinct from (old.check_in_at  at time zone 'Asia/Kolkata')::date
    or (new.check_out_at at time zone 'Asia/Kolkata')::date is distinct from (old.check_out_at at time zone 'Asia/Kolkata')::date
    or new.stay_type_id is distinct from old.stay_type_id
    or new.guest_name   is distinct from old.guest_name
    or new.guest_mobile is distinct from old.guest_mobile
  )
  execute function public.reset_sheets_sync();
