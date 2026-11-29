-- =============================================================================
-- 29 BOOKING AND ADVANCE IN ONE STEP (owner requirement)
--
-- Saves a new booking and records its advance in the SAME transaction: both happen or neither does. It only calls the
-- existing functions, so every rule still applies:
--   create_booking        (migration 14)  one tariff
--   create_booking_lines  (migration 27)  two or more tariffs (p_payload has "tariffs")
--   record_payment        (migration 26)  the money counts at once
-- p_payment: {amount_paise, method, provider_id, provider_other, payment_date}
-- The same save key is used for the booking and for its payment, so pressing Save twice changes nothing.
-- Additive: no table, column or row changes.
-- =============================================================================

create function public.create_booking_with_advance(p_payload jsonb, p_plan jsonb, p_payment jsonb, p_idem uuid)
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
  v_amount := public.pl_bigint(p_payment, 'amount_paise');
  if p_payment is null or coalesce(v_amount, 0) <= 0 then
    raise exception 'INVALID_INPUT' using detail = 'Please enter the advance amount.';
  end if;

  if p_payload ? 'tariffs' then
    v_booking := public.create_booking_lines(p_payload, p_plan, p_idem);
  else
    v_booking := public.create_booking(p_payload, p_plan, p_idem);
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
revoke all on function public.create_booking_with_advance(jsonb, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.create_booking_with_advance(jsonb, jsonb, jsonb, uuid) to authenticated;
