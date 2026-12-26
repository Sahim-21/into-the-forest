-- =============================================================================
-- 35 UNITS ARE GIVEN WHEN A BOOKING IS SAVED (owner requirement)
--
-- Staff choose the days and the stay type; the system gives each tariff line the first free unit of that stay type
-- (lowest label first). One unit per tariff line; the number of people is not compared with the unit size.
-- If no unit of the stay type is free on the booked days, the booking is NOT saved (NO_UNIT_FREE).
--
--   allocate_booking_units    internal: gives a unit to every tariff line of a booking that has none yet
--   create_booking_with_advance (replaced): saves the booking, gives its units, then records the advance; the advance
--                             is now optional (no payment = a booking that waits for its money), nothing else changes
--   sync_booking_units        trigger on bookings: a cancelled or no-show booking frees its units; a booking that already
--                             has units and whose days or stay type are edited gets its units chosen again
--
-- Bookings that were saved before this change have no units and are left alone. Nothing is deleted.
-- Two people saving at the same moment cannot get the same unit: unit allocation takes turns (one transaction-level
-- lock), and the rule of migration 33 refuses a taken unit so that the next free one is tried.
-- =============================================================================

create function public.allocate_booking_units(p_booking uuid)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  b       public.bookings;
  v_in    date;
  v_out   date;
  l       record;
  v_unit  uuid;
  v_done  boolean;
  v_count int := 0;
begin
  -- one allocation at a time, until this transaction ends: without this, two bookings asking for the same stay types
  -- in opposite order deadlock on each other's units
  perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));
  select * into b from public.bookings where id = p_booking;
  if b.id is null then
    raise exception 'NOT_FOUND' using detail = 'That booking was not found.';
  end if;
  if b.status in ('cancelled', 'no_show') then
    return 0;
  end if;
  v_in  := (b.check_in_at  at time zone 'Asia/Kolkata')::date;
  v_out := (b.check_out_at at time zone 'Asia/Kolkata')::date;

  -- one line per tariff: the booking itself when it has one tariff, else its tariff rows in order
  for l in
    select t.id as tariff_id, t.stay_type_id, t.line_no
      from public.booking_tariffs t
     where t.booking_id = b.id and b.tariff_lines > 1
    union all
    select null::uuid, b.stay_type_id, 1
     where b.tariff_lines = 1
    order by line_no
  loop
    -- the same save pressed twice: this line already has its unit
    continue when exists (
      select 1 from public.booking_unit_allocations a
       where a.booking_id = b.id and a.status = 'active' and a.booking_tariff_id is not distinct from l.tariff_id);

    v_done := false;
    for v_unit in
      select u.id from public.accommodation_units u
       where u.stay_type_id = l.stay_type_id and u.active
       order by u.unit_label
    loop
      begin
        insert into public.booking_unit_allocations (booking_id, booking_tariff_id, unit_id, check_in_date, check_out_date)
        values (b.id, l.tariff_id, v_unit, v_in, v_out);
        v_done := true;
        v_count := v_count + 1;
        exit;
      exception when exclusion_violation then
        null;   -- that unit is taken on those days: try the next one
      end;
    end loop;
    if not v_done then
      raise exception 'NO_UNIT_FREE' using detail = 'No unit of this stay type is free on those days.';
    end if;
  end loop;
  return v_count;
end
$$;
revoke all on function public.allocate_booking_units(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- create_booking_with_advance: now also gives the units; the advance is optional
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

  if p_payload ? 'tariffs' then
    v_booking := public.create_booking_lines(p_payload, p_plan, p_idem);
  else
    v_booking := public.create_booking(p_payload, p_plan, p_idem);
  end if;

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
-- a cancelled booking frees its units; an edited booking that has units gets them chosen again
-- ---------------------------------------------------------------------------
create function public.sync_booking_units()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status in ('cancelled', 'no_show') then
    update public.booking_unit_allocations set status = 'cancelled'
     where booking_id = new.id and status = 'active';
    return null;
  end if;
  -- only a booking that already has units (an older booking without units is left alone)
  if not exists (select 1 from public.booking_unit_allocations where booking_id = new.id and status = 'active') then
    return null;
  end if;
  -- take the same turn as a new booking BEFORE releasing anything, so an edit and a save cannot wait on each other
  perform pg_advisory_xact_lock(hashtext('public.booking_unit_allocations'));
  -- units whose days or stay type no longer match the booking are released ...
  update public.booking_unit_allocations a set status = 'cancelled'
   where a.booking_id = new.id and a.status = 'active'
     and (a.check_in_date  is distinct from (new.check_in_at  at time zone 'Asia/Kolkata')::date
       or a.check_out_date is distinct from (new.check_out_at at time zone 'Asia/Kolkata')::date
       or not exists (
            select 1 from public.accommodation_units u
             where u.id = a.unit_id
               and u.stay_type_id = (case when new.tariff_lines > 1
                                          then (select t.stay_type_id from public.booking_tariffs t where t.id = a.booking_tariff_id)
                                          else new.stay_type_id end)));
  -- ... and the lines left without a unit get one (or the edit is refused)
  perform public.allocate_booking_units(new.id);
  return null;
end
$$;
revoke all on function public.sync_booking_units() from public, anon, authenticated;

create trigger trg_80_sync_units after update of status, check_in_at, check_out_at, stay_type_id on public.bookings
  for each row execute function public.sync_booking_units();
