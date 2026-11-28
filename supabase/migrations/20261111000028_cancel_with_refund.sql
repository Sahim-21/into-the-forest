-- =============================================================================
-- 28 CANCEL AND REFUND IN ONE STEP (owner requirement)
--
-- Cancels a booking (or marks it no-show) and records the money paid back in the SAME transaction: both happen or
-- neither does. It only calls the existing functions, so every rule still applies:
--   cancel_booking  (migration 14)  charge, plan, history
--   record_refund   (migration 26)  never more than the money held; counts at once
-- p_refund: {amount_paise, method, provider_id, provider_other, reference_number, refund_date}
-- A cheque needs a file, so a cheque refund is recorded on the refund screen instead.
-- Additive: no table, column or row changes.
-- =============================================================================

create function public.cancel_with_refund(
  p_id uuid, p_expected_version int, p_kind public.booking_status, p_date date,
  p_charge bigint, p_reason text, p_charge_change_reason text, p_plan jsonb,
  p_refund jsonb, p_idem uuid
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  ex       record;
  v_cancel jsonb;
  v_refund jsonb;
begin
  perform public.require_active_user();
  if p_idem is null then
    raise exception 'INVALID_INPUT' using detail = 'The form did not send its save key.';
  end if;
  if p_refund is null or coalesce(public.pl_bigint(p_refund, 'amount_paise'), 0) <= 0 then
    raise exception 'INVALID_INPUT' using detail = 'Please enter the refund amount.';
  end if;

  -- Pressing the button twice: the refund for this key already exists, so the booking is already cancelled.
  select r.id, r.refund_code into ex from public.refunds r where r.idempotency_key = p_idem and r.booking_id = p_id;
  if found then
    return jsonb_build_object('id', p_id, 'refund_id', ex.id, 'refund_code', ex.refund_code, 'duplicate', true);
  end if;

  v_cancel := public.cancel_booking(p_id, p_expected_version, p_kind, p_date, p_charge, p_reason, p_charge_change_reason, p_plan);
  v_refund := public.record_refund(
    p_refund || jsonb_build_object('booking_id', p_id, 'reason', 'Booking cancelled'), '[]'::jsonb, p_idem);

  return v_cancel || jsonb_build_object('refund_id', v_refund -> 'id', 'refund_code', v_refund -> 'refund_code', 'duplicate', false);
end
$$;
revoke all on function public.cancel_with_refund(uuid, int, public.booking_status, date, bigint, text, text, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.cancel_with_refund(uuid, int, public.booking_status, date, bigint, text, text, jsonb, jsonb, uuid) to authenticated;
