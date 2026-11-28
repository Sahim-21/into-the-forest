-- =============================================================================
-- 27 SEVERAL TARIFFS IN ONE BOOKING (owner requirement)
--
-- A group may take different rooms, for example 2 people in 2-Sharing and 4 in 4-Sharing, each with its own tariff.
-- Such a booking keeps one row per tariff in booking_tariffs. On the booking itself pax and base amount are the
-- TOTALS, and the stay type and tariff columns hold the first line. A booking with one tariff is stored as before.
-- =============================================================================

create table public.booking_tariffs (
  id                      uuid primary key default gen_random_uuid(),
  booking_id              uuid     not null references public.bookings (id) on delete restrict,
  line_no                 int      not null,
  stay_type_id            smallint not null references public.stay_types (id),
  stay_type_name          text     not null,          -- snapshot at booking time
  tariff_per_person_paise bigint   not null,
  pax                     int      not null,
  amount_paise            bigint   not null,          -- pax x tariff (x nights if per night)
  created_at              timestamptz not null default now(),
  created_by              uuid references public.user_profiles (id),

  constraint booking_tariffs_line_key  unique (booking_id, line_no),
  constraint booking_tariffs_line_no   check (line_no between 1 and 10),
  constraint booking_tariffs_pax       check (pax between 1 and 1000),
  constraint booking_tariffs_amounts   check (tariff_per_person_paise between 0 and 1000000000000000
                                              and amount_paise between 0 and 1000000000000000)
);

alter table public.booking_tariffs enable row level security;
create policy "active users can read" on public.booking_tariffs
  for select to authenticated using ((select public.is_active_user()));
revoke all on public.booking_tariffs from public, anon, authenticated;
grant select on public.booking_tariffs to authenticated;

create trigger trg_00_no_delete   before delete   on public.booking_tariffs for each row       execute function public.prevent_delete();
create trigger trg_00_no_truncate before truncate on public.booking_tariffs for each statement execute function public.prevent_truncate();
create trigger trg_01_append_only before update   on public.booking_tariffs for each row       execute function public.prevent_update();
create trigger trg_20_stamp_created before insert on public.booking_tariffs for each row       execute function public.stamp_created();
create trigger trg_90_audit after insert or update on public.booking_tariffs for each row     execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- the amount rule: one tariff as before; several tariffs are checked against their lines
-- ---------------------------------------------------------------------------
alter table public.bookings add column tariff_lines smallint not null default 1;
alter table public.bookings add constraint bookings_tariff_lines_range check (tariff_lines between 1 and 10);

-- DESTRUCTIVE-APPROVED: owner approved replacing this check so that a booking can hold several tariffs; no data changes
alter table public.bookings drop constraint bookings_base_formula;
alter table public.bookings add constraint bookings_base_formula check (
  tariff_lines > 1
  or base_amount_paise = pax * tariff_per_person_paise *
    (case when pricing_method = 'per_person_per_night' then nights else 1 end)
);

create function public.check_booking_tariffs()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  b    public.bookings;
  t    record;
begin
  if tg_table_name = 'bookings' then v_id := new.id; else v_id := new.booking_id; end if;
  select * into b from public.bookings where id = v_id;
  select count(*)::int as n, coalesce(sum(x.pax), 0) as pax, coalesce(sum(x.amount_paise), 0) as amount,
         count(*) filter (where x.amount_paise <> x.pax * x.tariff_per_person_paise *
                            (case when b.pricing_method = 'per_person_per_night' then b.nights else 1 end)) as wrong
    into t
    from public.booking_tariffs x where x.booking_id = v_id;
  if b.tariff_lines = 1 then
    if t.n <> 0 then
      raise exception 'TARIFF_LINES_MISMATCH' using detail = 'A booking with one tariff has no separate tariff lines.';
    end if;
  elsif t.n <> b.tariff_lines or t.pax <> b.pax or t.amount <> b.base_amount_paise or t.wrong <> 0 then
    raise exception 'TARIFF_LINES_MISMATCH'
      using detail = 'The tariff lines do not add up to the booking. The dates and amounts of such a booking cannot be edited yet.';
  end if;
  return null;
end
$$;
revoke all on function public.check_booking_tariffs() from public, anon, authenticated;

create constraint trigger trg_99_tariffs after insert or update on public.bookings
  deferrable initially deferred for each row execute function public.check_booking_tariffs();
create constraint trigger trg_99_tariffs after insert on public.booking_tariffs
  deferrable initially deferred for each row execute function public.check_booking_tariffs();

-- ---------------------------------------------------------------------------
-- create a booking with 2 to 10 tariffs. Same rules as create_booking; payload has "tariffs":
--   [{stay_type_id, tariff_paise, pax}, ...] instead of stay_type_id / tariff_paise / pax
-- ---------------------------------------------------------------------------
create function public.create_booking_lines(p_payload jsonb, p_plan jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ex         record;
  v_resort   public.resorts;
  v_guest    public.guests;
  v_guest_id uuid := public.pl_uuid(p_payload, 'guest_id');
  v_cat      smallint := public.pl_bigint(p_payload, 'co_category_id');
  v_method   public.pricing_method;
  v_in       timestamptz := public.pl_timestamptz(p_payload, 'check_in_at');
  v_out      timestamptz := public.pl_timestamptz(p_payload, 'check_out_at');
  v_date     date := coalesce(public.pl_date(p_payload, 'booking_date'), public.today_ist());
  v_extra    bigint := public.pl_bigint(p_payload, 'extra_charges_paise', 0);
  v_disc     bigint := public.pl_bigint(p_payload, 'discount_paise', 0);
  v_adj      bigint := public.pl_bigint(p_payload, 'manual_adjustment_paise', 0);
  v_adj_why  text   := public.pl_text(p_payload, 'manual_adjustment_reason');
  v_lines    jsonb  := p_payload -> 'tariffs';
  v_n        int;
  v_line     jsonb;
  v_stay     smallint;
  v_pax      bigint;
  v_tariff   bigint;
  v_sum_pax  bigint := 0;
  v_base     bigint := 0;
  v_amounts  bigint[] := '{}';
  l          record;
  c          record;
  v_co       record;
  v_code     record;
  v_id       uuid := gen_random_uuid();
  v_rev      uuid := gen_random_uuid();
  v_plan_sum bigint;
  i          int;
begin
  perform public.require_active_user();
  if p_idem is null then
    raise exception 'INVALID_INPUT' using detail = 'The form did not send its save key.';
  end if;
  select b.id, b.booking_code into ex from public.bookings b where b.idempotency_key = p_idem;
  if found then
    return jsonb_build_object('id', ex.id, 'booking_code', ex.booking_code, 'duplicate', true);
  end if;

  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) not between 2 and 10 then
    raise exception 'INVALID_INPUT' using detail = 'Please enter between 2 and 10 tariffs.';
  end if;
  v_n := jsonb_array_length(v_lines);

  select * into v_resort from public.resorts where id = public.pl_uuid(p_payload, 'resort_id');
  if not found then
    raise exception 'NOT_FOUND' using detail = 'Please choose a resort.';
  end if;
  if v_guest_id is not null then
    select * into v_guest from public.guests where id = v_guest_id;
    if not found then raise exception 'NOT_FOUND' using detail = 'Guest not found.'; end if;
  else
    v_guest_id := public.upsert_guest(null, public.pl_text(p_payload, 'guest_name'), public.pl_text(p_payload, 'guest_mobile'),
                                      public.pl_text(p_payload, 'guest_email'));
    select * into v_guest from public.guests where id = v_guest_id;
  end if;

  begin
    v_method := public.pl_text(p_payload, 'pricing_method')::public.pricing_method;
  exception when invalid_text_representation then
    raise exception 'INVALID_INPUT' using detail = 'Please choose the pricing method.';
  end;
  if v_date not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'INVALID_INPUT' using detail = 'The booking date is not valid.';
  end if;
  select * into v_co from public.resolve_co(v_cat, public.pl_uuid(p_payload, 'co_entry_id'), public.pl_text(p_payload, 'co_name'), true);

  -- every line is checked and priced by the same calculation as a one-tariff booking
  for i in 0 .. v_n - 1 loop
    v_line := v_lines -> i;
    v_stay := public.pl_bigint(v_line, 'stay_type_id');
    v_pax := public.pl_bigint(v_line, 'pax');
    v_tariff := public.pl_bigint(v_line, 'tariff_paise');
    perform public.check_stay_type(v_stay);
    select * into l from public.calc_booking_amounts(v_method, v_pax, v_tariff, 0, 0, 0, null, v_in, v_out);
    v_amounts := v_amounts || l.base_paise;
    v_sum_pax := v_sum_pax + v_pax;
    v_base := v_base + l.base_paise;
  end loop;
  if v_sum_pax > 1000 then
    raise exception 'INVALID_INPUT' using detail = 'The number of guests (PAX) must be between 1 and 1000.';
  end if;
  -- extra charges, discount and a changed final amount apply once, to the total of the lines
  select * into c from public.calc_booking_amounts('per_person_per_stay', 1, v_base, v_extra, v_disc, v_adj, v_adj_why, v_in, v_out);

  select sum(x.amount_paise) into v_plan_sum from public.parse_plan(p_plan) x;
  if coalesce(v_plan_sum, 0) <> c.final_paise then
    raise exception 'PLAN_TOTAL_MISMATCH'
      using detail = format('The payment plan adds up to %s paise but the final amount is %s paise.', coalesce(v_plan_sum, 0), c.final_paise);
  end if;

  select * into v_code from public.next_booking_code(v_resort.id, v_date);
  v_line := v_lines -> 0;
  begin
    insert into public.bookings
      (id, booking_code, resort_id, booking_year, booking_seq, guest_id, guest_name, guest_mobile, pax,
       co_category_id, co_entry_id, co_name, stay_type_id, booking_date, check_in_at, check_out_at, nights,
       pricing_method, tariff_per_person_paise, base_amount_paise, extra_charges_paise, extra_charges_note,
       discount_paise, manual_adjustment_paise, manual_adjustment_reason, remarks, idempotency_key, tariff_lines)
    values
      (v_id, v_code.booking_code, v_resort.id, v_code.booking_year, v_code.booking_seq, v_guest.id, v_guest.full_name, v_guest.mobile, v_sum_pax::int,
       v_cat, v_co.out_entry, v_co.out_name, public.pl_bigint(v_line, 'stay_type_id'),
       v_date, v_in, v_out, c.nights,
       v_method, public.pl_bigint(v_line, 'tariff_paise'), v_base, v_extra, public.pl_text(p_payload, 'extra_charges_note'),
       v_disc, v_adj, v_adj_why, public.pl_text(p_payload, 'remarks'), p_idem, v_n);
  exception when unique_violation then
    select b.id, b.booking_code into ex from public.bookings b where b.idempotency_key = p_idem;
    if found then
      return jsonb_build_object('id', ex.id, 'booking_code', ex.booking_code, 'duplicate', true);
    end if;
    raise;
  end;

  insert into public.booking_tariffs (booking_id, line_no, stay_type_id, stay_type_name, tariff_per_person_paise, pax, amount_paise)
  select v_id, t.ord::int, s.id, s.name, public.pl_bigint(t.item, 'tariff_paise'), public.pl_bigint(t.item, 'pax')::int, v_amounts[t.ord::int]
    from jsonb_array_elements(v_lines) with ordinality as t(item, ord)
    join public.stay_types s on s.id = public.pl_bigint(t.item, 'stay_type_id');

  insert into public.payment_plan_revisions (id, booking_id, revision_no, source, amount_due_before, amount_due_after, locked_total_paise)
  values (v_rev, v_id, 1, 'created', null, c.final_paise, 0);
  insert into public.payment_schedules (booking_id, revision_id, line_no, label, due_date, amount_paise)
  select v_id, v_rev, x.line_no, x.label, x.due_date, x.amount_paise from public.parse_plan(p_plan) x;

  perform public.queue_pdf_job(v_id, 'booking created');
  return jsonb_build_object('id', v_id, 'booking_code', v_code.booking_code, 'duplicate', false);
end
$$;
revoke all on function public.create_booking_lines(jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.create_booking_lines(jsonb, jsonb, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- the booking PDF lists the tariffs
-- ---------------------------------------------------------------------------
create or replace function public.pdf_booking_data(p_booking uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  b     public.bookings;
  f     public.booking_financials;
  r     public.resorts;
  v_out jsonb;
begin
  perform public.pdf_actor();
  select * into b from public.bookings where id = p_booking;
  if not found then
    raise exception 'NOT_FOUND' using detail = 'Booking not found.';
  end if;
  select * into f from public.booking_financials where booking_id = p_booking;
  select * into r from public.resorts where id = b.resort_id;

  v_out := jsonb_build_object(
    'booking', jsonb_build_object(
      'code', b.booking_code,
      'status', b.status::text,
      'resort_name', r.name,
      'resort_code', r.code,
      'logo_path', r.logo_path,
      'booking_date', to_char(b.booking_date, 'YYYY-MM-DD'),
      'check_in', to_char(b.check_in_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI'),
      'check_out', to_char(b.check_out_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI'),
      'nights', b.nights,
      'pax', b.pax,
      'stay_type', b.stay_type_name,
      'co_category', b.co_category_name,
      'co_name', b.co_name,
      'pricing_method', b.pricing_method::text,
      'tariff_paise', b.tariff_per_person_paise,
      'base_paise', b.base_amount_paise,
      'extra_paise', b.extra_charges_paise,
      'extra_note', b.extra_charges_note,
      'total_paise', b.total_amount_paise,
      'discount_paise', b.discount_paise,
      'adjustment_paise', b.manual_adjustment_paise,
      'adjustment_reason', b.manual_adjustment_reason,
      'final_paise', b.final_amount_paise,
      'remarks', b.remarks
    ),
    'guest', jsonb_build_object('name', b.guest_name, 'mobile', b.guest_mobile),
    'cancellation', case when b.status in ('cancelled', 'no_show') then jsonb_build_object(
      'kind', b.status::text,
      'date', to_char(b.cancellation_date, 'YYYY-MM-DD'),
      'reason', b.cancellation_reason,
      'charge_paise', b.cancellation_charge_paise,
      'original_final_paise', b.final_amount_paise,
      'charge_change_reason', b.charge_change_reason) end,
    'plan', coalesce((
      select jsonb_agg(jsonb_build_object('label', s.label, 'due_date', to_char(s.due_date, 'YYYY-MM-DD'), 'amount_paise', s.amount_paise)
                       order by s.due_date, s.line_no, s.id)
        from public.payment_schedules s where s.booking_id = p_booking and s.superseded_at is null), '[]'::jsonb),
    'adjustments', coalesce((
      select jsonb_agg(jsonb_build_object('date', to_char(a.adjustment_date, 'YYYY-MM-DD'), 'amount_paise', a.amount_paise, 'reason', a.reason)
                       order by a.adjustment_date, a.created_at, a.id)
        from public.expected_adjustments a where a.booking_id = p_booking), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.payment_code, 'amount_paise', p.amount_paise, 'method', p.method::text,
               'provider', case when pp.name = 'Other' then coalesce(p.provider_other, pp.name) else pp.name end,
               'date', to_char(p.payment_date, 'YYYY-MM-DD'), 'status', p.status::text,
               'self_approved', coalesce(p.is_self_approved, false))
             order by p.payment_date, p.recorded_at, p.id)
        from public.payments p left join public.payment_providers pp on pp.id = p.provider_id
       where p.booking_id = p_booking), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', x.refund_code, 'amount_paise', x.amount_paise, 'method', x.method::text,
               'provider', case when pp.name = 'Other' then coalesce(x.provider_other, pp.name) else pp.name end,
               'date', to_char(x.refund_date, 'YYYY-MM-DD'), 'status', x.status::text, 'reason', x.reason,
               'self_approved', coalesce(x.is_self_approved, false))
             order by x.refund_date, x.recorded_at, x.id)
        from public.refunds x left join public.payment_providers pp on pp.id = x.provider_id
       where x.booking_id = p_booking), '[]'::jsonb),
    'corrections', coalesce((
      select jsonb_agg(jsonb_build_object(
               'record_code', c.record_code, 'kind', c.kind, 'file_name', c.file_name,
               'date', to_char(c.at_ist, 'YYYY-MM-DD'), 'by', c.by_name, 'reason', c.correction_reason)
             order by c.at_ist, c.proof_id)
        from (
          select f2.id as proof_id, f2.original_file_name as file_name, f2.correction_reason,
                 (f2.uploaded_at at time zone 'Asia/Kolkata') as at_ist, u.full_name as by_name,
                 coalesce(p2.payment_code, r2.refund_code) as record_code,
                 case when f2.payment_id is not null then 'payment' else 'refund' end as kind
            from public.proofs f2
            left join public.payments p2 on p2.id = f2.payment_id
            left join public.refunds r2 on r2.id = f2.refund_id
            left join public.user_profiles u on u.id = f2.uploaded_by
           where f2.is_correction and f2.hidden_at is null
             and (p2.booking_id = p_booking or r2.booking_id = p_booking)
        ) c), '[]'::jsonb),
    'totals', jsonb_build_object(
      'amount_due_paise', coalesce(f.due_paise, 0),
      'total_collection_paise', coalesce(f.total_collection_paise, 0),
      'waiting_paise', coalesce(f.waiting_paise, 0),
      'refunds_approved_paise', coalesce(f.refunds_approved_paise, 0),
      'refunds_waiting_paise', coalesce(f.refunds_waiting_paise, 0),
      'net_collection_paise', coalesce(f.net_collection_paise, 0),
      'pending_paise', coalesce(f.pending_paise, 0),
      'verified_remaining_paise', coalesce(f.verified_remaining_paise, 0),
      'extra_paise', coalesce(f.extra_paise, 0),
      'refund_due_paise', coalesce(f.refund_due_paise, 0))
  );
  -- several tariffs: listed one by one (left out otherwise, so older bookings keep the same content hash)
  if b.tariff_lines > 1 then
    v_out := v_out || jsonb_build_object('tariffs', (
      select jsonb_agg(jsonb_build_object('stay_type', t.stay_type_name, 'tariff_paise', t.tariff_per_person_paise,
                                          'pax', t.pax, 'amount_paise', t.amount_paise) order by t.line_no)
        from public.booking_tariffs t where t.booking_id = p_booking));
  end if;
  return v_out;
end
$$;
