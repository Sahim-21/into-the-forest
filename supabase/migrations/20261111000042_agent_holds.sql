-- =============================================================================
-- 42 AGENT HOLDS (client requirement)
--
-- Agents type their own name in the Owner spreadsheet to hold a room for a day. The app reads the sheet and keeps
-- each such name here. A held room cannot be given to a booking, unless the booking is saved for that hold.
--
--   room_holds             one row per room per day per name; 'active', then 'released' (name removed) or 'booked'
--   apply_sheet_holds       records what the sheet says for a range of days, and answers what to colour
--   mark_holds_painted      those cells have been coloured or cleared in both sheets
--   refuse_held_unit        trigger: an allocation over an active hold fails like a double booking
--   create_booking_with_advance (replaced): "hold_ids" in the booking takes those holds up
--   sheets_sync_snapshot (replaced): a held cell counts as occupied, so a booking's sheet write keeps the name
--
-- Additive: nothing is deleted.
-- =============================================================================

create table public.room_holds (
  id          uuid primary key default gen_random_uuid(),
  unit_id     uuid not null references public.accommodation_units (id) on delete restrict,
  day         date not null,
  held_by  text not null,
  status      text not null default 'active',
  created_at  timestamptz not null default now(),
  ended_at    timestamptz,
  -- when an active hold was coloured in both sheets, and when a released one had its colour removed
  drawn_at    timestamptz,
  cleared_at  timestamptz,
  constraint room_holds_status check (status in ('active', 'released', 'booked')),
  constraint room_holds_held_by_len check (length(btrim(held_by)) between 1 and 80)
);
create unique index room_holds_one_active on public.room_holds (unit_id, day) where status = 'active';
create index room_holds_day_idx on public.room_holds (day);

alter table public.room_holds enable row level security;
create policy "active users can read" on public.room_holds
  for select to authenticated using ((select public.is_active_user()));
revoke all on public.room_holds from public, anon, authenticated;
grant select on public.room_holds to authenticated;

create trigger trg_00_no_delete   before delete   on public.room_holds for each row       execute function public.prevent_delete();
create trigger trg_00_no_truncate before truncate on public.room_holds for each statement execute function public.prevent_truncate();

-- ---------------------------------------------------------------------------
-- a held room is taken. Raised as the same error as a double booking, so that automatic allocation tries the next
-- room and a chosen room is refused with UNIT_TAKEN.
-- ---------------------------------------------------------------------------
create function public.refuse_held_unit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'active' and exists (
       select 1 from public.room_holds h
        where h.unit_id = new.unit_id and h.status = 'active'
          and h.day >= new.check_in_date and h.day < greatest(new.check_out_date, new.check_in_date + 1)) then
    raise exception 'An agent holds that room.' using errcode = 'exclusion_violation';
  end if;
  return new;
end
$$;
revoke all on function public.refuse_held_unit() from public, anon, authenticated;
create trigger trg_12_holds before insert on public.booking_unit_allocations
  for each row execute function public.refuse_held_unit();

-- ---------------------------------------------------------------------------
-- p_cells: every unit cell with text in the Owner sheet between the two days, as [{unit, day, name}].
-- Returns {draw: held cells still to be coloured, clear: released cells whose colour is still to be removed}.
-- ---------------------------------------------------------------------------
create function public.apply_sheet_holds(p_from date, p_to date, p_cells jsonb)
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
      select u.id as unit_id, x.day, left(btrim(x.name), 80) as name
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
    select cells.unit_id, cells.day, t.name,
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
      if c.sheets_sync_status = 'synced' and c.name is distinct from btrim(c.guest_name) then
        perform set_config('app.sheets_sync', 'on', true);
        update public.bookings set sheets_sync_status = 'pending', sheets_sync_attempts = 0 where id = c.booking_id;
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

create function public.mark_holds_painted(p_ids uuid[])
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update public.room_holds
     set drawn_at   = case when status = 'active' then now() else drawn_at end,
         cleared_at = case when status = 'released' then now() else cleared_at end
   where id = any(p_ids);
  return true;
end
$$;

revoke all on function public.apply_sheet_holds(date, date, jsonb) from public, anon, authenticated;
revoke all on function public.mark_holds_painted(uuid[]) from public, anon, authenticated;
grant execute on function public.apply_sheet_holds(date, date, jsonb) to service_role;
grant execute on function public.mark_holds_painted(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- create_booking_with_advance (migration 41) plus: "hold_ids" takes holds up
-- ---------------------------------------------------------------------------
create or replace function public.create_booking_with_advance(p_payload jsonb, p_plan jsonb, p_payment jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_amount  bigint;
  v_final   bigint;
  v_booking jsonb;
  v_payment jsonb;
  v_units   uuid[];
begin
  perform public.require_active_user();
  if p_idem is null then
    raise exception 'INVALID_INPUT' using detail = 'The form did not send its save key.';
  end if;
  if p_payment is not null then
    v_amount := public.pl_bigint(p_payment, 'amount_paise');
    if coalesce(v_amount, 0) <= 0 then
      raise exception 'INVALID_INPUT' using detail = 'Please enter the advance amount.';
    end if;
  end if;

  -- the chosen units, one place per tariff line (empty = the system picks)
  if p_payload ? 'tariffs' then
    v_booking := public.create_booking_lines(p_payload, p_plan, p_idem);
    select array_agg(public.pl_uuid(x.line, 'unit_id') order by x.n) into v_units
      from jsonb_array_elements(p_payload -> 'tariffs') with ordinality x(line, n);
  else
    v_booking := public.create_booking(p_payload, p_plan, p_idem);
    v_units := array[public.pl_uuid(p_payload, 'unit_id')];
  end if;

  -- the holds this booking was made for: only those of a chosen room, on the booked days
  if jsonb_typeof(p_payload -> 'hold_ids') = 'array' then
    perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));
    update public.room_holds h set status = 'booked', ended_at = now()
      from public.bookings b
     where b.id = (v_booking ->> 'id')::uuid
       and h.status = 'active' and h.unit_id = any(v_units)
       and h.id::text in (select jsonb_array_elements_text(p_payload -> 'hold_ids'))
       and h.day >= (b.check_in_at at time zone 'Asia/Kolkata')::date
       and h.day < greatest((b.check_out_at at time zone 'Asia/Kolkata')::date,
                            (b.check_in_at at time zone 'Asia/Kolkata')::date + 1);
  end if;

  -- chosen ones first, so that an automatic line never takes a unit another line asked for
  perform public.choose_booking_units((v_booking ->> 'id')::uuid, v_units);
  perform public.allocate_booking_units((v_booking ->> 'id')::uuid);

  if p_payment is null then
    return v_booking;
  end if;

  select b.final_amount_paise into v_final from public.bookings b where b.id = (v_booking ->> 'id')::uuid;
  if v_amount > v_final then
    raise exception 'INVALID_INPUT' using detail = 'The advance cannot be more than the total.';
  end if;

  v_payment := public.record_payment(
    p_payment || jsonb_build_object('booking_id', v_booking -> 'id'), '[]'::jsonb, p_idem);

  return v_booking || jsonb_build_object(
    'payment_id', v_payment -> 'id', 'payment_code', v_payment -> 'payment_code', 'warnings', v_payment -> 'warnings');
end
$$;

-- ---------------------------------------------------------------------------
-- sheets_sync_snapshot (migration 38) plus: held cells count as occupied
-- ---------------------------------------------------------------------------
create or replace function public.sheets_sync_snapshot(p_booking uuid)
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
      select jsonb_agg(jsonb_build_object('unit', x.unit_label, 'guest_name', x.name,
                                          'check_in', x.check_in_date, 'check_out', x.check_out_date))
        from (
          select u.unit_label, a.unit_id, o.guest_name as name, a.check_in_date, a.check_out_date
            from public.booking_unit_allocations a
            join public.bookings o on o.id = a.booking_id
            join public.accommodation_units u on u.id = a.unit_id
           where a.status = 'active'
          union all
          select u.unit_label, h.unit_id, h.held_by, h.day, h.day + 1
            from public.room_holds h
            join public.accommodation_units u on u.id = h.unit_id
           where h.status = 'active'
        ) x
       where exists (select 1 from mine m where m.unit_id = x.unit_id
                      and m.days && daterange(x.check_in_date, greatest(x.check_out_date, x.check_in_date + 1), '[)'))
    ), '[]'::jsonb),
    'units', public.sheets_units())
    from public.bookings b
   where b.id = p_booking
$$;
