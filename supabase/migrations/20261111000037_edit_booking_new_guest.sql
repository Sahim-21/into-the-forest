-- =============================================================================
-- 37 A NEW GUEST TYPED ON EDIT BOOKING IS SAVED (bug fix)
--
-- Edit Booking lets staff choose "Use a different guest" and type a new name and mobile. update_booking only looked at
-- guest_id, so the typed guest was silently ignored while the screen said the booking was saved. It now adds the guest
-- and links the booking to it in the same transaction, the way create_booking does. Nothing else in the function
-- changes. (Number 36 is taken by the sheet tracking columns.)
-- =============================================================================

create or replace function public.update_booking(
  p_id uuid, p_expected_version int, p_payload jsonb, p_plan jsonb default null,
  p_move_overdue bigint default 0, p_reason text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  cur       public.bookings;
  v_guest   public.guests;
  v_new_guest uuid;
  v_cat     smallint;
  v_method  public.pricing_method;
  v_in      timestamptz;
  v_out     timestamptz;
  v_date    date;
  v_pax     bigint;
  v_tariff  bigint;
  v_extra   bigint;
  v_disc    bigint;
  v_adj     bigint;
  v_adj_why text;
  v_stay    smallint;
  v_entry   uuid;
  v_typed   text;
  v_co_name text;
  v_co      record;
  c         record;
  v_inputs_changed boolean;
  v_due_after bigint;
  v_rev     uuid;
begin
  perform public.require_active_user();
  select * into cur from public.bookings where id = p_id for update;
  if not found then
    raise exception 'NOT_FOUND' using detail = 'Booking not found.';
  end if;
  if cur.version <> p_expected_version then
    raise exception 'STALE_RECORD' using detail = 'Someone else changed this booking. Please reload.';
  end if;

  if public.pl_uuid(p_payload, 'resort_id') is not null and public.pl_uuid(p_payload, 'resort_id') <> cur.resort_id then
    raise exception 'ID_FIELDS_LOCKED' using detail = 'The resort cannot be changed after the Booking ID is issued.';
  end if;
  v_date := coalesce(public.pl_date(p_payload, 'booking_date'), cur.booking_date);
  if extract(year from v_date)::int <> cur.booking_year then
    raise exception 'ID_FIELDS_LOCKED' using detail = 'The year of the booking date cannot be changed after the Booking ID is issued.';
  end if;

  v_in     := coalesce(public.pl_timestamptz(p_payload, 'check_in_at'), cur.check_in_at);
  v_out    := coalesce(public.pl_timestamptz(p_payload, 'check_out_at'), cur.check_out_at);
  v_pax    := coalesce(public.pl_bigint(p_payload, 'pax'), cur.pax);
  v_tariff := coalesce(public.pl_bigint(p_payload, 'tariff_paise'), cur.tariff_per_person_paise);
  v_extra  := coalesce(public.pl_bigint(p_payload, 'extra_charges_paise'), cur.extra_charges_paise);
  v_disc   := coalesce(public.pl_bigint(p_payload, 'discount_paise'), cur.discount_paise);
  v_adj    := coalesce(public.pl_bigint(p_payload, 'manual_adjustment_paise'), cur.manual_adjustment_paise);
  v_adj_why := case when p_payload ? 'manual_adjustment_reason' then public.pl_text(p_payload, 'manual_adjustment_reason') else cur.manual_adjustment_reason end;
  v_stay   := coalesce(public.pl_bigint(p_payload, 'stay_type_id'), cur.stay_type_id);
  begin
    v_method := coalesce(public.pl_text(p_payload, 'pricing_method')::public.pricing_method, cur.pricing_method);
  exception when invalid_text_representation then
    raise exception 'INVALID_INPUT' using detail = 'Please choose the pricing method.';
  end;
  v_cat := coalesce(public.pl_bigint(p_payload, 'co_category_id'), cur.co_category_id);
  if v_stay is distinct from cur.stay_type_id then
    perform public.check_stay_type(v_stay);    -- only a NEW or CHANGED choice must be switched on
  end if;

  -- C/O: checked again only if the category or the chosen name changed (an old, now switched-off choice may stay on an
  -- old booking, and a renamed category changes nothing: the booking keeps its own copy of the names).
  v_entry := case when p_payload ? 'co_entry_id' then public.pl_uuid(p_payload, 'co_entry_id') else cur.co_entry_id end;
  v_typed := case when p_payload ? 'co_name' then public.pl_text(p_payload, 'co_name') else cur.co_name end;
  if v_cat is distinct from cur.co_category_id or v_entry is distinct from cur.co_entry_id then
    select * into v_co from public.resolve_co(v_cat, v_entry, v_typed, true);
    v_entry := v_co.out_entry;
    v_co_name := v_co.out_name;
  elsif cur.co_mode = 'typed' and v_typed is distinct from cur.co_name then
    if v_typed is null then
      raise exception 'INVALID_INPUT' using detail = 'Please type the name for this category.';
    end if;
    v_co_name := left(v_typed, 120);
  else
    v_co_name := cur.co_name;
  end if;

  if public.pl_uuid(p_payload, 'guest_id') is not null and public.pl_uuid(p_payload, 'guest_id') <> cur.guest_id then
    select * into v_guest from public.guests where id = public.pl_uuid(p_payload, 'guest_id');
    if not found then raise exception 'NOT_FOUND' using detail = 'Guest not found.'; end if;
  elsif public.pl_uuid(p_payload, 'guest_id') is null and (p_payload ? 'guest_name' or p_payload ? 'guest_mobile') then
    -- a newly typed guest: added as a guest and linked to the booking, exactly as create_booking does
    v_new_guest := public.upsert_guest(null, public.pl_text(p_payload, 'guest_name'), public.pl_text(p_payload, 'guest_mobile'),
                                   public.pl_text(p_payload, 'guest_email'));
    select * into v_guest from public.guests where id = v_new_guest;
  end if;

  select * into c from public.calc_booking_amounts(v_method, v_pax, v_tariff, v_extra, v_disc, v_adj, v_adj_why, v_in, v_out);

  v_inputs_changed := (v_method, v_pax, v_tariff, c.nights, v_extra, v_disc, v_adj)
                      is distinct from
                      (cur.pricing_method, cur.pax::bigint, cur.tariff_per_person_paise, cur.nights, cur.extra_charges_paise, cur.discount_paise, cur.manual_adjustment_paise);
  if v_inputs_changed and cur.status not in ('cancelled', 'no_show') then
    perform public.require_reason(p_reason, 5);
  end if;

  update public.bookings set
    guest_id = coalesce(v_guest.id, guest_id),
    guest_name = coalesce(v_guest.full_name, guest_name),
    guest_mobile = coalesce(v_guest.mobile, guest_mobile),
    pax = v_pax::int, co_category_id = v_cat, co_entry_id = v_entry, co_name = v_co_name,
    stay_type_id = v_stay, booking_date = v_date, check_in_at = v_in, check_out_at = v_out, nights = c.nights,
    pricing_method = v_method, tariff_per_person_paise = v_tariff, base_amount_paise = c.base_paise,
    extra_charges_paise = v_extra,
    extra_charges_note = case when p_payload ? 'extra_charges_note' then public.pl_text(p_payload, 'extra_charges_note') else extra_charges_note end,
    discount_paise = v_disc, manual_adjustment_paise = v_adj, manual_adjustment_reason = v_adj_why,
    remarks = case when p_payload ? 'remarks' then public.pl_text(p_payload, 'remarks') else remarks end
  where id = p_id;

  select b.amount_due_paise into v_due_after from public.bookings b where b.id = p_id;
  if cur.status not in ('cancelled', 'no_show') and (v_due_after <> cur.amount_due_paise or p_plan is not null or coalesce(p_move_overdue, 0) > 0) then
    v_rev := public.apply_plan_change(
      p_id, case when v_due_after <> cur.amount_due_paise then 'amount_change' when coalesce(p_move_overdue, 0) > 0 then 'move_overdue' else 'plan_change' end,
      case when v_due_after <> cur.amount_due_paise then 'amount_change'::public.adjustment_source else 'plan_change'::public.adjustment_source end,
      coalesce(p_reason, 'Booking updated'), p_plan, 'booking', p_move_overdue);
  end if;

  perform public.queue_pdf_job(p_id, 'booking updated');
  return jsonb_build_object('id', p_id, 'version', (select b.version from public.bookings b where b.id = p_id), 'revision_id', v_rev);
end
$$;
