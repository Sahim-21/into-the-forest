-- =============================================================================
-- 32 NEW STAY TYPES (owner requirement)
--
-- The resort now sells these four stay types:
--   Wooden Cottage - 12 Sharing, Wooden Cottage - 15 Sharing, Glass Dormitory - 20 Sharing, Couple Room
-- (the dash in the first three names is the long dash, written below as \2013 because migrations are plain ASCII).
--
-- Rows are never deleted (every table is protected against deletes), so the old sharing types are switched OFF
-- instead: they no longer appear in the Add Booking list, and old bookings keep showing their old name.
-- An old type that an existing booking or tariff line still uses is NOT touched at all, so the owner can decide
-- later whether those bookings are relabeled or left as they are.
-- Only data in stay_types changes. No table, column, function or other row is changed.
-- =============================================================================

insert into public.stay_types (name, is_active, sort_order) values
  (U&'Wooden Cottage \2013 12 Sharing', true, 1),
  (U&'Wooden Cottage \2013 15 Sharing', true, 2),
  (U&'Glass Dormitory \2013 20 Sharing', true, 3),
  ('Couple Room',                        true, 4);

update public.stay_types s
   set is_active = false
 where s.name in ('2-Sharing', '4-Sharing', '8-Sharing', '12-Sharing', '24-Sharing')
   and s.is_active
   and not exists (select 1 from public.bookings b where b.stay_type_id = s.id)
   and not exists (select 1 from public.booking_tariffs t where t.stay_type_id = s.id);
