-- =============================================================================
-- 26 NO APPROVAL STEP; NO SCREENSHOT FOR UPI AND CARD (owner decision)
--
-- 1. A payment or refund recorded by the app counts at once: record_payment and record_refund add it and approve it
--    in the same transaction, as the person who recorded it. All the existing rules (limits, locks, history, audit)
--    still apply because they call the existing functions.
-- 2. A screenshot or receipt is required for cheques only. UPI and card may be saved without one.
--
-- Additive: no table, column or row changes. Records already waiting stay waiting until someone approves them.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- the screenshot rule (checked again at commit)
-- ---------------------------------------------------------------------------
create or replace function public.check_proof_rule()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  pid uuid;
  rid uuid;
  m   public.payment_method;
begin
  if tg_table_name = 'payments' then
    pid := new.id;
  elsif tg_table_name = 'refunds' then
    rid := new.id;
  else
    pid := new.payment_id;
    rid := new.refund_id;
  end if;

  if pid is not null then
    select p.method into m from public.payments p where p.id = pid;
  else
    select r.method into m from public.refunds r where r.id = rid;
  end if;

  if m = 'cheque'
     and not exists (select 1 from public.proofs f
                     where f.hidden_at is null
                       and ((pid is not null and f.payment_id = pid) or (rid is not null and f.refund_id = rid))) then
    raise exception 'PROOF_REQUIRED'
      using detail = 'A screenshot or receipt is required for cheque payments and refunds.';
  end if;
  return null;
end
$$;

-- ---------------------------------------------------------------------------
-- add_payment and add_refund: unchanged except which methods need a file
-- ---------------------------------------------------------------------------
create or replace function public.add_payment(p_payload jsonb, p_files jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ex       record;
  b        public.bookings;
  pos      record;
  v_method public.payment_method;
  v_amount bigint := public.pl_bigint(p_payload, 'amount_paise');
  v_prov   smallint := public.pl_bigint(p_payload, 'provider_id');
  v_other  text := left(public.pl_text(p_payload, 'provider_other'), 60);
  v_ref    text := left(public.pl_text(p_payload, 'reference_number'), 100);
  v_date   date := public.pl_date(p_payload, 'payment_date');
  v_id     uuid := gen_random_uuid();
  v_warn   jsonb := '[]'::jsonb;
  v_files  int;
  v_pending bigint;
begin
  perform public.require_active_user();
  if p_idem is null then
    raise exception 'INVALID_INPUT' using detail = 'The form did not send its save key.';
  end if;
  select p.id, p.payment_code into ex from public.payments p where p.idempotency_key = p_idem;
  if found then
    return jsonb_build_object('id', ex.id, 'payment_code', ex.payment_code, 'duplicate', true, 'warnings', '[]'::jsonb);
  end if;

  select * into b from public.bookings where id = public.pl_uuid(p_payload, 'booking_id') for update;   -- lock order: booking first
  if not found then
    raise exception 'NOT_FOUND' using detail = 'Booking not found.';
  end if;
  begin
    v_method := public.pl_text(p_payload, 'method')::public.payment_method;
  exception when invalid_text_representation then
    raise exception 'INVALID_INPUT' using detail = 'Please choose how the money was paid.';
  end;
  if v_amount is null or v_amount <= 0 or v_amount > 1000000000000000 then
    raise exception 'INVALID_INPUT' using detail = 'Please enter an amount above zero.';
  end if;
  if v_date is null then
    raise exception 'INVALID_INPUT' using detail = 'Please enter the payment date.';
  end if;
  perform public.check_provider(v_method, v_prov, v_other);

  select * into pos from public.money_position(b.id);
  if b.status in ('cancelled', 'no_show') then            -- FR-PAY-11
    v_pending := greatest(pos.due_paise - (pos.approved_paise + pos.waiting_paise - pos.refunded_paise), 0);
    if v_pending = 0 then
      raise exception 'PAYMENT_ON_CANCELLED' using detail = 'There is no unpaid cancellation charge to collect on this booking.';
    end if;
  end if;

  if v_method = 'cheque' and coalesce(jsonb_array_length(case when jsonb_typeof(p_files) = 'array' then p_files end), 0) = 0 then
    raise exception 'PROOF_REQUIRED' using detail = 'A screenshot or receipt is required for cheque payments.';
  end if;

  begin
    insert into public.payments (id, booking_id, amount_paise, method, provider_id, provider_other, payment_date, payment_time, reference_number, remarks, idempotency_key)
    values (v_id, b.id, v_amount, v_method, v_prov, v_other, v_date, public.pl_time(p_payload, 'payment_time'), v_ref,
            left(public.pl_text(p_payload, 'remarks'), 500), p_idem);
  exception when unique_violation then
    select p.id, p.payment_code into ex from public.payments p where p.idempotency_key = p_idem;
    if found then
      return jsonb_build_object('id', ex.id, 'payment_code', ex.payment_code, 'duplicate', true, 'warnings', '[]'::jsonb);
    end if;
    raise;
  end;
  v_files := public.insert_proofs('payment', v_id, p_files, b.id::text || '/', false, null);

  -- warnings never block saving (FR-PAY-6)
  if v_ref is not null and exists (select 1 from public.payments o where o.id <> v_id and o.reference_number = v_ref and o.status <> 'rejected') then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'DUPLICATE_REFERENCE'));
  end if;
  if exists (select 1 from public.proofs f join public.proofs g on g.sha256 = f.sha256 and g.id <> f.id where f.payment_id = v_id) then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'DUPLICATE_FILE'));
  end if;
  if pos.approved_paise + pos.waiting_paise - pos.refunded_paise + v_amount > pos.due_paise then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'ABOVE_AMOUNT_DUE'));
  end if;

  perform public.queue_pdf_job(b.id, 'payment added');
  return jsonb_build_object('id', v_id, 'payment_code', (select p.payment_code from public.payments p where p.id = v_id),
                            'duplicate', false, 'warnings', v_warn);
end
$$;

create or replace function public.add_refund(p_payload jsonb, p_files jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ex       record;
  b        public.bookings;
  pos      record;
  v_method public.payment_method;
  v_amount bigint := public.pl_bigint(p_payload, 'amount_paise');
  v_prov   smallint := public.pl_bigint(p_payload, 'provider_id');
  v_other  text := left(public.pl_text(p_payload, 'provider_other'), 60);
  v_ref    text := left(public.pl_text(p_payload, 'reference_number'), 100);
  v_date   date := public.pl_date(p_payload, 'refund_date');
  v_reason text := left(public.pl_text(p_payload, 'reason'), 500);
  v_id     uuid := gen_random_uuid();
  v_warn   jsonb := '[]'::jsonb;
  v_refund_due bigint;
begin
  perform public.require_active_user();
  if p_idem is null then
    raise exception 'INVALID_INPUT' using detail = 'The form did not send its save key.';
  end if;
  select r.id, r.refund_code into ex from public.refunds r where r.idempotency_key = p_idem;
  if found then
    return jsonb_build_object('id', ex.id, 'refund_code', ex.refund_code, 'duplicate', true, 'warnings', '[]'::jsonb);
  end if;

  select * into b from public.bookings where id = public.pl_uuid(p_payload, 'booking_id') for update;   -- booking first
  if not found then
    raise exception 'NOT_FOUND' using detail = 'Booking not found.';
  end if;
  begin
    v_method := public.pl_text(p_payload, 'method')::public.payment_method;
  exception when invalid_text_representation then
    raise exception 'INVALID_INPUT' using detail = 'Please choose how the money was sent back.';
  end;
  if v_amount is null or v_amount <= 0 or v_amount > 1000000000000000 then
    raise exception 'INVALID_INPUT' using detail = 'Please enter an amount above zero.';
  end if;
  if v_date is null then
    raise exception 'INVALID_INPUT' using detail = 'Please enter the refund date.';
  end if;
  if v_reason is null or length(v_reason) < 5 then
    raise exception 'REASON_REQUIRED' using detail = 'Please write the reason for the refund (at least 5 characters).';
  end if;
  perform public.check_provider(v_method, v_prov, v_other);
  if v_method = 'cheque' and coalesce(jsonb_array_length(case when jsonb_typeof(p_files) = 'array' then p_files end), 0) = 0 then
    raise exception 'PROOF_REQUIRED' using detail = 'A screenshot or receipt is required for cheque refunds.';
  end if;

  select * into pos from public.money_position(b.id);
  v_refund_due := greatest((pos.approved_paise - pos.refunded_paise) - pos.due_paise, 0);
  if b.status not in ('cancelled', 'no_show') and v_refund_due = 0 then      -- Q12
    raise exception 'REFUND_NOT_ALLOWED' using detail = 'This booking has not been overpaid, so there is nothing to refund.';
  end if;

  begin
    insert into public.refunds (id, booking_id, amount_paise, method, provider_id, provider_other, refund_date, refund_time, reference_number, reason, remarks, idempotency_key)
    values (v_id, b.id, v_amount, v_method, v_prov, v_other, v_date, public.pl_time(p_payload, 'refund_time'), v_ref, v_reason,
            left(public.pl_text(p_payload, 'remarks'), 500), p_idem);
  exception when unique_violation then
    select r.id, r.refund_code into ex from public.refunds r where r.idempotency_key = p_idem;
    if found then
      return jsonb_build_object('id', ex.id, 'refund_code', ex.refund_code, 'duplicate', true, 'warnings', '[]'::jsonb);
    end if;
    raise;
  end;
  perform public.insert_proofs('refund', v_id, p_files, 'refunds/' || b.id::text || '/', false, null);

  if v_ref is not null and exists (select 1 from public.refunds o where o.id <> v_id and o.reference_number = v_ref and o.status <> 'rejected') then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'DUPLICATE_REFERENCE'));
  end if;
  if exists (select 1 from public.proofs f join public.proofs g on g.sha256 = f.sha256 and g.id <> f.id where f.refund_id = v_id) then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'DUPLICATE_FILE'));
  end if;
  if v_amount > greatest(v_refund_due - pos.refund_waiting_paise, 0) then
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'ABOVE_REFUND_DUE'));
  end if;

  perform public.queue_pdf_job(b.id, 'refund added');
  return jsonb_build_object('id', v_id, 'refund_code', (select r.refund_code from public.refunds r where r.id = v_id),
                            'duplicate', false, 'warnings', v_warn);
end
$$;

-- ---------------------------------------------------------------------------
-- record and approve in one step
-- ---------------------------------------------------------------------------
create function public.record_payment(p_payload jsonb, p_files jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r   jsonb;
  cur record;
begin
  r := public.add_payment(p_payload, p_files, p_idem);
  select p.status, p.version into cur from public.payments p where p.id = (r ->> 'id')::uuid;
  if cur.status = 'waiting' then
    perform public.approve_payment((r ->> 'id')::uuid, cur.version);
  end if;
  return r;
end
$$;
revoke all on function public.record_payment(jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.record_payment(jsonb, jsonb, uuid) to authenticated;

create function public.record_refund(p_payload jsonb, p_files jsonb, p_idem uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r   jsonb;
  cur record;
begin
  r := public.add_refund(p_payload, p_files, p_idem);
  select f.status, f.version into cur from public.refunds f where f.id = (r ->> 'id')::uuid;
  if cur.status = 'waiting' then
    perform public.approve_refund((r ->> 'id')::uuid, cur.version);
  end if;
  return r;
end
$$;
revoke all on function public.record_refund(jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.record_refund(jsonb, jsonb, uuid) to authenticated;
