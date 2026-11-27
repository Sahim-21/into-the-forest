-- =============================================================================
-- 18 STARTING RESORT
--
-- A single resort for Into the Forest Resort.
--
-- A resort's CODE is the first part of every Booking ID. It can be changed
-- freely until the resort has its first booking, and is locked after that
-- (guard_resort_code), so rename the code BEFORE the first real booking if a
-- different code is wanted.
--
-- Safe to run more than once: a name or code that already exists is left alone.
-- =============================================================================
insert into public.resorts (code, name)
select v.code, v.name
from (values
  ('ITF', 'Into the Forest Resort')
) as v(code, name)
where not exists (select 1 from public.resorts r where r.code = v.code or lower(r.name) = lower(v.name));
