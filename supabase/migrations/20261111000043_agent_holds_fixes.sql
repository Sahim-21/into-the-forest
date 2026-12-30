-- =============================================================================
-- 43 AGENT HOLDS: two faults in apply_sheet_holds (migration 42), found by testing
--
--   * a guest's name over 80 letters never matched its cell, so the booking was written again on every look
--   * a name typed over a booking while staff were editing it deadlocked, and one of the two was thrown out
--
-- Only the function changes. No table or data is touched.
-- =============================================================================

create or replace function public.apply_sheet_holds(p_from date, p_to date, p_cells jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
begin
  if p_from is null or p_to is null or p_to < p_from or jsonb_typeof(p_cells) is distinct from 'array' then
    raise exception 'INVALID_INPUT' using detail = 'A range of days and the cells are needed.';
  end if;
  -- the same turn as booking allocation
  perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));

  for c in
    with typed as (
      select u.id as unit_id, x.day, left(btrim(x.name), 80) as name, btrim(x.name) as typed_name
        from jsonb_to_recordset(p_cells) x(unit text, day date, name text)
        join public.accommodation_units u on u.unit_label = x.unit
       where x.day between p_from and p_to and btrim(coalesce(x.name, '')) <> ''
    ), cells as (
      select unit_id, day from typed
      union
      select unit_id, day from public.room_holds where status = 'active' and day between p_from and p_to
      union
      -- booked cells, so that an erased guest name is noticed
      select a.unit_id, g.d::date
        from public.booking_unit_allocations a
        cross join lateral generate_series(a.check_in_date, greatest(a.check_out_date - 1, a.check_in_date),
                                           interval '1 day') g(d)
       where a.status = 'active' and g.d::date between p_from and p_to
    )
    select cells.unit_id, cells.day, t.name, t.typed_name,
           o.id as booking_id, o.guest_name, o.sheets_sync_status
      from cells
      left join typed t using (unit_id, day)
      left join lateral (
        select b.id, b.guest_name, b.sheets_sync_status
          from public.booking_unit_allocations a
          join public.bookings b on b.id = a.booking_id
         where a.unit_id = cells.unit_id and a.status = 'active'
           and cells.day >= a.check_in_date and cells.day < greatest(a.check_out_date, a.check_in_date + 1)
         limit 1) o on true
     -- a cell the app has still to clear shows an old guest's name, not an agent's
     where not exists (
       select 1 from public.booking_unit_allocations a
         join public.bookings b on b.id = a.booking_id
        where a.unit_id = cells.unit_id and a.status = 'cancelled' and b.sheets_sync_status <> 'synced'
          and cells.day >= a.check_in_date and cells.day < greatest(a.check_out_date, a.check_in_date + 1))
  loop
    if c.booking_id is not null then
      -- the cell belongs to a booking: if someone typed over or erased it, write the booking again. One that is not
      -- written yet is left alone, so its count of failed tries stands.
      -- The whole text is compared: a guest's name may be longer than a hold keeps.
      -- A booking somebody is saving right now is left (skip locked): waiting for it while holding the turn its save
      -- needs would deadlock. The next look finds it again.
      if c.sheets_sync_status = 'synced' and c.typed_name is distinct from btrim(c.guest_name) then
        perform set_config('app.sheets_sync', 'on', true);
        update public.bookings set sheets_sync_status = 'pending', sheets_sync_attempts = 0
         where id in (select b.id from public.bookings b where b.id = c.booking_id for update skip locked);
        perform set_config('app.sheets_sync', '', true);
      end if;
      continue;
    end if;
    update public.room_holds
       set status = 'released', ended_at = now(),
           -- replaced by another name: the cell stays coloured
           cleared_at = case when c.name is null then null else now() end
     where unit_id = c.unit_id and day = c.day and status = 'active' and held_by is distinct from c.name;
    if c.name is not null then
      insert into public.room_holds (unit_id, day, held_by) values (c.unit_id, c.day, c.name)
      on conflict (unit_id, day) where status = 'active' do nothing;
    end if;
  end loop;

  return jsonb_build_object(
    'draw', coalesce((
      select jsonb_agg(jsonb_build_object('id', h.id, 'unit', u.unit_label, 'category', s.name, 'day', h.day)
                       order by h.day, u.unit_label)
        from public.room_holds h
        join public.accommodation_units u on u.id = h.unit_id
        join public.stay_types s on s.id = u.stay_type_id
       where h.status = 'active' and h.drawn_at is null and h.day between p_from and p_to), '[]'::jsonb),
    'clear', coalesce((
      select jsonb_agg(jsonb_build_object('id', h.id, 'unit', u.unit_label, 'category', s.name, 'day', h.day)
                       order by h.day, u.unit_label)
        from public.room_holds h
        join public.accommodation_units u on u.id = h.unit_id
        join public.stay_types s on s.id = u.stay_type_id
       where h.status = 'released' and h.cleared_at is null and h.day between p_from and p_to
         and not exists (select 1 from public.room_holds n
                          where n.unit_id = h.unit_id and n.day = h.day and n.status = 'active')
         and not exists (select 1 from public.booking_unit_allocations a
                          where a.unit_id = h.unit_id and a.status = 'active'
                            and h.day >= a.check_in_date
                            and h.day < greatest(a.check_out_date, a.check_in_date + 1))), '[]'::jsonb));
end
$$;
