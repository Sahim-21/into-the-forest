/**
 * Migration 33: physical units and their allocations. The database itself must refuse a double booking.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createBooking, dateOffset, setupWorld, type World } from "./fixtures";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

const unit = async (label: string) =>
  (
    await w.db.q<{ id: string; stay_type_id: number }>(
      `select id, stay_type_id from public.accommodation_units where unit_label = $1`,
      [label],
    )
  )[0];

/** A booking (Couple Room stay type) from `inOff` days from today, for `nights` nights. Returns its id and days. */
async function bookingFor(inOff: number, nights: number) {
  const b = await createBooking(w, { checkInOffset: inOff, nights });
  return {
    id: b.id,
    inDate: await dateOffset(w.db, inOff),
    outDate: await dateOffset(w.db, inOff + nights),
  };
}
type Stay = Awaited<ReturnType<typeof bookingFor>>;

const allocate = (
  s: Stay,
  unitId: string,
  days: { inDate?: string; outDate?: string } = {},
) =>
  w.db.q(
    `insert into public.booking_unit_allocations (booking_id, unit_id, check_in_date, check_out_date) values ($1, $2, $3, $4)`,
    [s.id, unitId, days.inDate ?? s.inDate, days.outDate ?? s.outDate],
  );

describe("UNIT: physical units and allocations (migration 33)", () => {
  it("UNIT-01: the ten real units are seeded under the right stay types", async () => {
    const rows = await w.db.q<{ label: string; stay: string }>(
      `select u.unit_label label, s.name stay from public.accommodation_units u join public.stay_types s on s.id = u.stay_type_id order by u.unit_label`,
    );
    expect(rows.map((r) => `${r.stay} | ${r.label}`)).toEqual([
      "Wooden Cottage \u2013 12 Sharing | Block 1",
      "Wooden Cottage \u2013 12 Sharing | Block 2",
      "Wooden Cottage \u2013 12 Sharing | Block 3",
      "Wooden Cottage \u2013 12 Sharing | Block 4",
      "Wooden Cottage \u2013 12 Sharing | Block 5",
      "Wooden Cottage \u2013 15 Sharing | Block 6",
      "Couple Room | Couple Room 1",
      "Couple Room | Couple Room 2",
      "Couple Room | Couple Room 3",
      "Glass Dormitory \u2013 20 Sharing | Glass Dormitory \u2013 20 Sharing",
    ]);
  });

  it("UNIT-02: two active allocations of one unit on overlapping days are refused by the database", async () => {
    const u = await unit("Couple Room 1");
    const a = await bookingFor(10, 3);
    const b = await bookingFor(12, 2);
    await allocate(a, u.id);
    await expect(allocate(b, u.id)).rejects.toThrow(
      /booking_unit_allocations_no_overlap/,
    );
  });

  it("UNIT-03: leaving on a date does not block arriving on it; another unit is free on the same days", async () => {
    const u = await unit("Couple Room 2");
    const other = await unit("Couple Room 3");
    const a = await bookingFor(20, 2);
    const b = await bookingFor(22, 2);
    const c = await bookingFor(20, 2);
    await allocate(a, u.id);
    await allocate(b, u.id);
    await allocate(c, other.id);
  });

  it("UNIT-04: a same-day stay occupies that day", async () => {
    const u = await unit("Couple Room 3");
    const a = await bookingFor(40, 0);
    const b = await bookingFor(40, 0);
    await allocate(a, u.id);
    await expect(allocate(b, u.id)).rejects.toThrow(/no_overlap/);
  });

  it("UNIT-05: a cancelled allocation is kept but no longer blocks the unit", async () => {
    const u = await unit("Couple Room 1");
    const a = await bookingFor(60, 3);
    const b = await bookingFor(61, 1);
    await allocate(a, u.id);
    await expect(allocate(b, u.id)).rejects.toThrow(/no_overlap/);
    await w.db.q(
      `update public.booking_unit_allocations set status = 'cancelled' where booking_id = $1`,
      [a.id],
    );
    await allocate(b, u.id);
    const [{ n }] = await w.db.q<{ n: number }>(
      `select count(*)::int n from public.booking_unit_allocations where booking_id = $1 and status = 'cancelled'`,
      [a.id],
    );
    expect(n).toBe(1);
  });

  it("UNIT-06: nothing is deleted or changed except cancelling an allocation and switching a unit off", async () => {
    const u = await unit("Couple Room 2");
    const a = await bookingFor(80, 1);
    await allocate(a, u.id);
    await expect(
      w.db.q(`delete from public.booking_unit_allocations`),
    ).rejects.toThrow();
    await expect(
      w.db.q(`delete from public.accommodation_units`),
    ).rejects.toThrow();
    await expect(
      w.db.q(
        `update public.booking_unit_allocations set check_out_date = check_out_date + 5 where booking_id = $1`,
        [a.id],
      ),
    ).rejects.toThrow(/IMMUTABLE_FIELD/);
    await w.db.q(
      `update public.booking_unit_allocations set status = 'cancelled' where booking_id = $1`,
      [a.id],
    );
    await expect(
      w.db.q(
        `update public.booking_unit_allocations set status = 'active' where booking_id = $1`,
        [a.id],
      ),
    ).rejects.toThrow(/IMMUTABLE_FIELD/);
    await expect(
      w.db.q(
        `update public.accommodation_units set unit_label = 'X' where id = $1`,
        [u.id],
      ),
    ).rejects.toThrow(/IMMUTABLE_FIELD/);
    await w.db.q(
      `update public.accommodation_units set active = false where id = $1`,
      [u.id],
    );
    await expect(allocate(await bookingFor(90, 1), u.id)).rejects.toThrow(
      /INVALID_INPUT/,
    );
  });

  it("UNIT-07: an allocation must match its booking: stay type and days", async () => {
    const u = await unit("Couple Room 3");
    const wood = await unit("Block 6");
    const a = await bookingFor(100, 2);
    await expect(allocate(a, wood.id)).rejects.toThrow(/INVALID_INPUT/);
    await expect(
      allocate(a, u.id, { outDate: await dateOffset(w.db, 103) }),
    ).rejects.toThrow(/INVALID_INPUT/);
    await expect(
      allocate(a, u.id, {
        inDate: a.outDate,
        outDate: a.inDate,
      }),
    ).rejects.toThrow();
  });

  it("UNIT-08: nobody can write these tables directly; signed-in users can read them", async () => {
    const rows = await w.db.q<{ t: string; w: boolean; r: boolean }>(
      `select c.relname t,
              has_table_privilege('authenticated', c.oid, 'insert,update,delete') w,
              has_table_privilege('authenticated', c.oid, 'select') r
         from pg_class c where c.relname in ('accommodation_units', 'booking_unit_allocations') order by 1`,
    );
    expect(rows).toEqual([
      { t: "accommodation_units", w: false, r: true },
      { t: "booking_unit_allocations", w: false, r: true },
    ]);
  });
});
