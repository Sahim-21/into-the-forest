-- =============================================================================
-- 41 STAFF CHOOSE THE ROOM (owner requirement)
--
-- Until now the system gave every tariff line the first free unit of its stay type. Staff may now say which one.
--   choose_booking_units      internal: gives the chosen units to a booking that has just been saved
--   create_booking_with_advance (replaced): reads "unit_id" from the booking (or from each tariff line); a line
--                             without one still gets the first free unit
--   update_booking_with_unit  Edit Booking: the usual edit, then the move to the chosen unit, in one transaction
--
-- A chosen unit that is already taken on those days refuses the whole save (UNIT_TAKEN). Nothing is deleted: a unit
-- that is given up stays as a cancelled allocation, which is how the spreadsheet sync knows which cells to clear.
-- =============================================================================

create function public.choose_booking_units(p_booking uuid, p_units uuid[])
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b public.bookings;
  l record;
begin
  if p_units is null or array_remove(p_units, null) = '{}' then
    return;
  end if;
  -- the same turn as automatic allocation (migration 35)
  perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));
  select * into b from public.bookings where id = p_booking;
  if b.id is null then
    raise exception 'NOT_FOUND' using detail = 'That booking was not found.';
  end if;
  for l in
    select t.id as tariff_id, t.line_no::int as line_no
      from public.booking_tariffs t
     where t.booking_id = b.id and b.tariff_lines > 1
    union all
    select null::uuid, 1
     where b.tariff_lines = 1
    order by line_no
  loop
    continue when p_units[l.line_no] is null;
    -- the same save pressed twice: this line already has its unit
    continue when exists (
      select 1 from public.booking_unit_allocations a
       where a.booking_id = b.id and a.status = 'active' and a.booking_tariff_id is not distinct from l.tariff_id);
    begin
      insert into public.booking_unit_allocations (booking_id, booking_tariff_id, unit_id, check_in_date, check_out_date)
      values (b.id, l.tariff_id, p_units[l.line_no],
              (b.check_in_at at time zone 'Asia/Kolkata')::date, (b.check_out_at at time zone 'Asia/Kolkata')::date);
    exception when exclusion_violation then
      raise exception 'UNIT_TAKEN' using detail = 'That room is already booked on those days. Please choose another.';
    end;
  end loop;
end
$$;
revoke all on function public.choose_booking_units(uuid, uuid[]) from public, anon, authenticated;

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

create function public.update_booking_with_unit(
  p_id uuid, p_expected_version int, p_payload jsonb, p_unit uuid,
  p_plan jsonb default null, p_move_overdue bigint default 0, p_reason text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b        public.bookings;
  v_result jsonb;
begin
  -- update_booking checks the user, the version and every value; changed days move the unit automatically there
  v_result := public.update_booking(p_id, p_expected_version, p_payload, p_plan, p_move_overdue, p_reason);
  select * into b from public.bookings where id = p_id;
  if p_unit is null or b.status in ('cancelled', 'no_show') or b.tariff_lines > 1 then
    return v_result;
  end if;
  perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));
  if exists (select 1 from public.booking_unit_allocations a
              where a.booking_id = p_id and a.status = 'active' and a.unit_id = p_unit) then
    return v_result;
  end if;
  update public.booking_unit_allocations set status = 'cancelled' where booking_id = p_id and status = 'active';
  perform public.choose_booking_units(p_id, array[p_unit]);

  -- a move alone changes no column the spreadsheet trigger watches, so say here that the sheets are behind
  perform set_config('app.sheets_sync', 'on', true);
  update public.bookings set sheets_sync_status = 'pending', sheets_sync_attempts = 0 where id = p_id;
  perform set_config('app.sheets_sync', '', true);
  return v_result;
end
$$;

revoke all on function public.update_booking_with_unit(uuid, int, jsonb, uuid, jsonb, bigint, text) from public, anon;
grant execute on function public.update_booking_with_unit(uuid, int, jsonb, uuid, jsonb, bigint, text) to authenticated;
