-- =============================================================================
-- 38 WHAT THE SPREADSHEET SYNC READS, AND HOW IT RECORDS THE RESULT
--
-- sheets_units          the units, in the order the spreadsheet shows them
-- sheets_sync_snapshot  one booking, ALL its unit allocations (active and cancelled), and who holds those units on
--                       those days now, read in one statement so the parts agree with each other
-- mark_sheets_sync      records 'synced' or 'failed', only if the booking is still the version that was read
--
-- Recording a result is bookkeeping, not an edit: it must not move the booking's version (staff would be told
-- "someone else changed this"), its "last updated" stamp or its history. mark_sheets_sync raises a flag for the
-- length of its one UPDATE, and those three triggers on bookings stand down while it is up.
--
-- All three functions are for the server only (service role).
-- =============================================================================

create or replace trigger trg_20_stamp_updated before update on public.bookings
  for each row when (coalesce(current_setting('app.sheets_sync', true), '') <> 'on')
  execute function public.stamp_updated();
create or replace trigger trg_30_bump_version before update on public.bookings
  for each row when (coalesce(current_setting('app.sheets_sync', true), '') <> 'on')
  execute function public.bump_version();
create or replace trigger trg_90_audit after insert or update on public.bookings
  for each row when (coalesce(current_setting('app.sheets_sync', true), '') <> 'on')
  execute function public.audit_row_change();

create function public.sheets_units()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('label', u.unit_label, 'category', s.name)
                            order by s.sort_order, s.name, u.unit_label), '[]'::jsonb)
    from public.accommodation_units u
    join public.stay_types s on s.id = u.stay_type_id
   where u.active
$$;

create function public.sheets_sync_snapshot(p_booking uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with mine as (
    select a.unit_id, u.unit_label, s.name as category, a.status, a.check_in_date, a.check_out_date,
           daterange(a.check_in_date, greatest(a.check_out_date, a.check_in_date + 1), '[)') as days
      from public.booking_unit_allocations a
      join public.accommodation_units u on u.id = a.unit_id
      join public.stay_types s on s.id = u.stay_type_id
     where a.booking_id = p_booking
  )
  select jsonb_build_object(
    'version', b.version,
    'allocations', coalesce((
      select jsonb_agg(jsonb_build_object('unit', m.unit_label, 'category', m.category, 'status', m.status,
                                          'check_in', m.check_in_date, 'check_out', m.check_out_date)
                       order by m.check_in_date, m.unit_label)
        from mine m), '[]'::jsonb),
    'occupied', coalesce((
      select jsonb_agg(jsonb_build_object('unit', u.unit_label, 'guest_name', o.guest_name,
                                          'check_in', a.check_in_date, 'check_out', a.check_out_date))
        from public.booking_unit_allocations a
        join public.bookings o on o.id = a.booking_id
        join public.accommodation_units u on u.id = a.unit_id
       where a.status = 'active'
         and exists (select 1 from mine m where m.unit_id = a.unit_id
                      and m.days && daterange(a.check_in_date, greatest(a.check_out_date, a.check_in_date + 1), '[)'))
    ), '[]'::jsonb),
    'units', public.sheets_units())
    from public.bookings b
   where b.id = p_booking
$$;

create function public.mark_sheets_sync(p_booking uuid, p_expected_version int, p_result text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_done boolean;
begin
  if p_result is null or p_result not in ('synced', 'failed') then
    raise exception 'INVALID_INPUT' using detail = 'The result must be synced or failed.';
  end if;
  perform set_config('app.sheets_sync', 'on', true);
  update public.bookings
     set sheets_sync_status   = p_result,
         sheets_sync_attempts = sheets_sync_attempts + 1,
         last_synced_at       = case when p_result = 'synced' then now() else last_synced_at end
   where id = p_booking and version = p_expected_version;
  v_done := found;
  perform set_config('app.sheets_sync', '', true);
  return v_done;
end
$$;

revoke all on function public.sheets_units() from public, anon, authenticated;
revoke all on function public.sheets_sync_snapshot(uuid) from public, anon, authenticated;
revoke all on function public.mark_sheets_sync(uuid, int, text) from public, anon, authenticated;
grant execute on function public.sheets_units() to service_role;
grant execute on function public.sheets_sync_snapshot(uuid) to service_role;
grant execute on function public.mark_sheets_sync(uuid, int, text) to service_role;
