-- =============================================================================
-- 31 SPLIT PAYMENT (owner requirement)
--
-- A guest sometimes pays part of the pending amount in cash and the rest by UPI or card. Add Payment can now save
-- those parts together: one payment per method, all in the SAME transaction, so either every part is saved or none is.
-- It only calls record_payment (migration 26), so every rule, limit, warning, history and audit entry still applies.
-- p_parts: [{"payload": {...same as record_payment...}, "idem": "<uuid>"}, ...]  2 or 3 parts, each a different method,
-- all for the same booking. Each part has its own save key, so pressing Save twice changes nothing.
-- Additive: no table, column or row changes.
-- =============================================================================

create function public.record_split_payment(p_parts jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  part     jsonb;
  v_booking text;
  v_methods text[] := '{}';
  v_method  text;
  r         jsonb;
  v_out     jsonb := '[]'::jsonb;
begin
  perform public.require_active_user();
  if p_parts is null or jsonb_typeof(p_parts) <> 'array'
     or jsonb_array_length(p_parts) < 2 or jsonb_array_length(p_parts) > 3 then
    raise exception 'INVALID_INPUT' using detail = 'A split payment needs two or three parts.';
  end if;

  for part in select * from jsonb_array_elements(p_parts) loop
    if jsonb_typeof(part -> 'payload') <> 'object' or nullif(part ->> 'idem', '') is null then
      raise exception 'INVALID_INPUT' using detail = 'A part of the split payment is incomplete.';
    end if;
    if v_booking is null then
      v_booking := part -> 'payload' ->> 'booking_id';
    elsif v_booking is distinct from part -> 'payload' ->> 'booking_id' then
      raise exception 'INVALID_INPUT' using detail = 'All parts of a split payment must be for the same booking.';
    end if;
    v_method := part -> 'payload' ->> 'method';
    if v_method = any(v_methods) then
      raise exception 'INVALID_INPUT' using detail = 'Each part of a split payment must use a different method.';
    end if;
    v_methods := v_methods || v_method;
  end loop;

  for part in select * from jsonb_array_elements(p_parts) loop
    r := public.record_payment(part -> 'payload', '[]'::jsonb, (part ->> 'idem')::uuid);
    v_out := v_out || jsonb_build_array(r);
  end loop;

  return jsonb_build_object('payments', v_out);
end
$$;
revoke all on function public.record_split_payment(jsonb) from public, anon, authenticated;
grant execute on function public.record_split_payment(jsonb) to authenticated;
