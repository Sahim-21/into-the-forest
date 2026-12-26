-- =============================================================================
-- 39 SPREADSHEET SYNCS TAKE TURNS
--
-- Two syncs that write the same cell at the same moment can leave the older answer on the sheet. The app runs as many
-- separate copies, so the turn has to be kept here. A transaction lock cannot do it (each call from the app is its own
-- transaction), so it is a lease: one row that says who is writing and until when. A copy that dies simply lets its
-- time run out.
--
--   claim_sheets_sync_lock    take the turn if it is free or has run out
--   renew_sheets_sync_lock    keep it; false once anyone else has had it since, so a slow run stops writing
--   release_sheets_sync_lock  give it up (only your own)
--
-- The table is reached through these three functions only, by the server (service role).
-- =============================================================================

create table public.sheets_sync_lock (
  id         boolean primary key default true,
  holder     uuid,
  expires_at timestamptz,
  constraint sheets_sync_lock_one_row check (id),
  constraint sheets_sync_lock_whole   check ((holder is null) = (expires_at is null))
);
insert into public.sheets_sync_lock default values;

alter table public.sheets_sync_lock enable row level security;
revoke all on public.sheets_sync_lock from public, anon, authenticated, service_role;

create trigger trg_00_no_delete   before delete   on public.sheets_sync_lock for each row       execute function public.prevent_delete();
create trigger trg_00_no_truncate before truncate on public.sheets_sync_lock for each statement execute function public.prevent_truncate();

create function public.claim_sheets_sync_lock(p_holder uuid, p_seconds int)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if p_holder is null or p_seconds is null or p_seconds not between 1 and 600 then
    raise exception 'INVALID_INPUT' using detail = 'A holder and a time from 1 to 600 seconds are needed.';
  end if;
  -- two callers at once: the second waits for the first's row, then checks this condition again
  update public.sheets_sync_lock
     set holder = p_holder, expires_at = clock_timestamp() + make_interval(secs => p_seconds)
   where id and (holder is null or holder = p_holder or expires_at <= clock_timestamp());
  return found;
end
$$;

create function public.renew_sheets_sync_lock(p_holder uuid, p_seconds int)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if p_holder is null or p_seconds is null or p_seconds not between 1 and 600 then
    raise exception 'INVALID_INPUT' using detail = 'A holder and a time from 1 to 600 seconds are needed.';
  end if;
  update public.sheets_sync_lock
     set expires_at = clock_timestamp() + make_interval(secs => p_seconds)
   where id and holder = p_holder;
  return found;
end
$$;

create function public.release_sheets_sync_lock(p_holder uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.sheets_sync_lock set holder = null, expires_at = null where id and holder = p_holder;
  return found;
end
$$;

revoke all on function public.claim_sheets_sync_lock(uuid, int) from public, anon, authenticated;
revoke all on function public.renew_sheets_sync_lock(uuid, int) from public, anon, authenticated;
revoke all on function public.release_sheets_sync_lock(uuid) from public, anon, authenticated;
grant execute on function public.claim_sheets_sync_lock(uuid, int) to service_role;
grant execute on function public.renew_sheets_sync_lock(uuid, int) to service_role;
grant execute on function public.release_sheets_sync_lock(uuid) to service_role;
