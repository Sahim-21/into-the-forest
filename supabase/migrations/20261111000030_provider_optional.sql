-- =============================================================================
-- 30 PAYMENT APP / CARD TYPE OPTIONAL (owner requirement)
--
-- Add Booking no longer asks which payment app or card type was used for a UPI or card advance. check_provider
-- (migration 15) now lets UPI and card go without one. When one IS given, the same checks as before still apply:
-- it must exist, be active and match the method, and "Other" still needs a name. Cash still cannot have one.
-- Additive: no table, column or row changes.
-- =============================================================================

create or replace function public.check_provider(p_method public.payment_method, p_provider smallint, p_other text)
returns void language plpgsql stable security definer set search_path = ''
as $$
declare v_name text;
begin
  if p_method in ('upi', 'card') then
    if p_provider is null then
      return;
    end if;
    select pp.name into v_name from public.payment_providers pp where pp.id = p_provider and pp.method = p_method and pp.is_active;
    if v_name is null then
      raise exception 'INVALID_INPUT' using detail = 'That payment app is not available.';
    end if;
    if v_name = 'Other' and p_other is null then
      raise exception 'INVALID_INPUT' using detail = 'Please write the name of the payment app.';
    end if;
  elsif p_provider is not null then
    raise exception 'INVALID_INPUT' using detail = 'A payment app can only be chosen for UPI and card.';
  end if;
end
$$;
revoke all on function public.check_provider(public.payment_method, smallint, text) from public, anon, authenticated;
