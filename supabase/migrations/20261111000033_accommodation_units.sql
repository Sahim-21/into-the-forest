-- =============================================================================
-- 33 PHYSICAL UNITS AND UNIT ALLOCATIONS (owner requirement)
--
-- accommodation_units       one row per physical unit (Block 1 to Block 6, the glass dormitory, Couple Room 1 to 3)
-- booking_unit_allocations  one row per unit given to a booking (or to one of its tariff lines) for the booking's days
--
-- The database itself refuses a double booking: two ACTIVE allocations of the same unit can never cover the same day
-- (exclusion constraint). A cancelled allocation is kept (rows are never deleted) but no longer blocks anything.
--
-- Nothing in the booking screens or functions uses these tables yet. Additive: no existing table, column or function
-- changes. The seed needs the stay types from migration 32.
-- =============================================================================

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------------
-- accommodation_units
-- ---------------------------------------------------------------------------
create table public.accommodation_units (
  id           uuid primary key default gen_random_uuid(),
  stay_type_id smallint not null references public.stay_types (id),
  unit_label   text     not null,
  active       boolean  not null default true,
  created_at   timestamptz not null default now(),

  constraint accommodation_units_label_len check (length(btrim(unit_label)) between 1 and 60)
);
create unique index accommodation_units_label_key on public.accommodation_units (lower(unit_label));
create index accommodation_units_stay_type_idx on public.accommodation_units (stay_type_id);

-- ---------------------------------------------------------------------------
-- booking_unit_allocations
-- booking_tariff_id is empty for a booking with ONE tariff (such a booking has no booking_tariffs row, migration 27).
-- The days are the booking's own days (all tariff lines of a booking share one check-in and one check-out).
-- Arriving and leaving on the same date still occupies that day; leaving on a date does not block arriving on it.
-- ---------------------------------------------------------------------------
create table public.booking_unit_allocations (
  id                uuid primary key default gen_random_uuid(),
  booking_id        uuid not null references public.bookings (id) on delete restrict,
  booking_tariff_id uuid references public.booking_tariffs (id) on delete restrict,
  unit_id           uuid not null references public.accommodation_units (id) on delete restrict,
  check_in_date     date not null,
  check_out_date    date not null,
  status            text not null default 'active',
  created_at        timestamptz not null default now(),

  constraint booking_unit_allocations_status check (status in ('active', 'cancelled')),
  constraint booking_unit_allocations_dates  check (check_out_date >= check_in_date),
  -- no double booking: the same unit cannot have two active allocations on the same day
  constraint booking_unit_allocations_no_overlap exclude using gist (
    unit_id with =,
    daterange(check_in_date, greatest(check_out_date, check_in_date + 1), '[)') with &&
  ) where (status = 'active')
);
create index booking_unit_allocations_booking_idx on public.booking_unit_allocations (booking_id);
create index booking_unit_allocations_tariff_idx  on public.booking_unit_allocations (booking_tariff_id) where booking_tariff_id is not null;

-- ---------------------------------------------------------------------------
-- security: read for active users, no direct writes (functions do the writing), no deletes
-- ---------------------------------------------------------------------------
alter table public.accommodation_units enable row level security;
create policy "active users can read" on public.accommodation_units
  for select to authenticated using ((select public.is_active_user()));
revoke all on public.accommodation_units from public, anon, authenticated;
grant select on public.accommodation_units to authenticated;

alter table public.booking_unit_allocations enable row level security;
create policy "active users can read" on public.booking_unit_allocations
  for select to authenticated using ((select public.is_active_user()));
revoke all on public.booking_unit_allocations from public, anon, authenticated;
grant select on public.booking_unit_allocations to authenticated;

-- ---------------------------------------------------------------------------
-- change rules
--   a unit: only "active" may change (the label and stay type are fixed)
--   an allocation: only active -> cancelled, nothing else
-- ---------------------------------------------------------------------------
create function public.guard_unit_change()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.stay_type_id is distinct from old.stay_type_id
     or new.unit_label is distinct from old.unit_label
     or new.created_at is distinct from old.created_at then
    raise exception 'IMMUTABLE_FIELD' using detail = 'Only the active switch of a unit can be changed.';
  end if;
  return new;
end
$$;
revoke all on function public.guard_unit_change() from public, anon, authenticated;

create function public.guard_allocation_change()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.booking_id is distinct from old.booking_id
     or new.booking_tariff_id is distinct from old.booking_tariff_id
     or new.unit_id is distinct from old.unit_id
     or new.check_in_date is distinct from old.check_in_date
     or new.check_out_date is distinct from old.check_out_date
     or new.created_at is distinct from old.created_at then
    raise exception 'IMMUTABLE_FIELD' using detail = 'An allocation cannot be changed, only cancelled.';
  end if;
  if new.status is distinct from old.status and not (old.status = 'active' and new.status = 'cancelled') then
    raise exception 'IMMUTABLE_FIELD' using detail = 'A cancelled allocation cannot be made active again.';
  end if;
  return new;
end
$$;
revoke all on function public.guard_allocation_change() from public, anon, authenticated;

-- a new allocation must be consistent with its booking: its tariff line, the stay type of the unit and the days
create function public.check_unit_allocation()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  b          public.bookings;
  v_stay     smallint;
  v_unit_st  smallint;
  v_unit_on  boolean;
begin
  select * into b from public.bookings where id = new.booking_id;
  if b.id is null then
    raise exception 'NOT_FOUND' using detail = 'That booking was not found.';
  end if;
  if new.booking_tariff_id is null then
    if b.tariff_lines > 1 then
      raise exception 'INVALID_INPUT' using detail = 'Please choose which tariff this unit is for.';
    end if;
    v_stay := b.stay_type_id;
  else
    select t.stay_type_id into v_stay from public.booking_tariffs t
     where t.id = new.booking_tariff_id and t.booking_id = new.booking_id;
    if v_stay is null then
      raise exception 'INVALID_INPUT' using detail = 'That tariff does not belong to this booking.';
    end if;
  end if;
  select u.stay_type_id, u.active into v_unit_st, v_unit_on from public.accommodation_units u where u.id = new.unit_id;
  if v_unit_st is null then
    raise exception 'NOT_FOUND' using detail = 'That unit was not found.';
  end if;
  if new.status = 'active' and not v_unit_on then
    raise exception 'INVALID_INPUT' using detail = 'That unit is not available.';
  end if;
  if v_unit_st is distinct from v_stay then
    raise exception 'INVALID_INPUT' using detail = 'That unit is not of the stay type booked.';
  end if;
  if new.check_in_date is distinct from (b.check_in_at at time zone 'Asia/Kolkata')::date
     or new.check_out_date is distinct from (b.check_out_at at time zone 'Asia/Kolkata')::date then
    raise exception 'INVALID_INPUT' using detail = 'The days must be the days of the booking.';
  end if;
  return new;
end
$$;
revoke all on function public.check_unit_allocation() from public, anon, authenticated;

create trigger trg_00_no_delete   before delete   on public.accommodation_units for each row       execute function public.prevent_delete();
create trigger trg_00_no_truncate before truncate on public.accommodation_units for each statement execute function public.prevent_truncate();
create trigger trg_10_guard       before update   on public.accommodation_units for each row       execute function public.guard_unit_change();
create trigger trg_90_audit       after insert or update on public.accommodation_units for each row execute function public.audit_row_change();

create trigger trg_00_no_delete   before delete   on public.booking_unit_allocations for each row       execute function public.prevent_delete();
create trigger trg_00_no_truncate before truncate on public.booking_unit_allocations for each statement execute function public.prevent_truncate();
create trigger trg_10_guard       before update   on public.booking_unit_allocations for each row       execute function public.guard_allocation_change();
create trigger trg_11_check       before insert   on public.booking_unit_allocations for each row       execute function public.check_unit_allocation();
create trigger trg_90_audit       after insert or update on public.booking_unit_allocations for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- the ten real units
-- ---------------------------------------------------------------------------
insert into public.accommodation_units (stay_type_id, unit_label)
select s.id, v.label
  from (values
    (U&'Wooden Cottage \2013 12 Sharing',  'Block 1'),
    (U&'Wooden Cottage \2013 12 Sharing',  'Block 2'),
    (U&'Wooden Cottage \2013 12 Sharing',  'Block 3'),
    (U&'Wooden Cottage \2013 12 Sharing',  'Block 4'),
    (U&'Wooden Cottage \2013 12 Sharing',  'Block 5'),
    (U&'Wooden Cottage \2013 15 Sharing',  'Block 6'),
    (U&'Glass Dormitory \2013 20 Sharing', U&'Glass Dormitory \2013 20 Sharing'),
    ('Couple Room',                         'Couple Room 1'),
    ('Couple Room',                         'Couple Room 2'),
    ('Couple Room',                         'Couple Room 3')
  ) as v(stay, label)
  join public.stay_types s on s.name = v.stay;
