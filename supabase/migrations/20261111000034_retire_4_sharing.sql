-- =============================================================================
-- 34 SWITCH OFF 4-SHARING (owner decision)
--
-- 4-Sharing has no physical unit behind it, so staff must not be able to choose it for a new booking. Migration 32 left
-- it on because a cancelled booking uses it; that booking keeps its stay type (rows are never deleted or relabeled).
-- Only the on/off switch of one stay type changes.
-- =============================================================================

update public.stay_types
   set is_active = false
 where name = '4-Sharing' and is_active;
