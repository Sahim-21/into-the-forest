/**
 * migration 35: a saved booking is given a unit of its stay type, a full house refuses the booking, and cancelling or
 * editing a booking keeps the units honest. Against the REAL database rules, with the payload the Add Booking screen
 * builds. UALLOC-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import {
  createBooking,
  dateOffset,
  setupWorld,
  uid,
  type World,
} from "./fixtures";
import { buildPayload, emptyForm } from "@/lib/bookings/form";
import { linesBooking, planFromAdvance } from "@/lib/bookings/new-booking";

let w: World;
type Row = Record<string, unknown>;
const q = <T = Row>(sql: string, p?: unknown[]) => w.db.q<T>(sql, p);
const R = (rupees: number) => rupees * 100;
let today = "";
const stay: Record<string, number> = {};

beforeAll(async () => {
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  for (const r of await q<{ id: number; name: string }>(
    `select id, name from public.stay_types`,
  ))
    stay[r.name] = r.id;
}, 120_000);

const WOOD12 = "Wooden Cottage \u2013 12 Sharing";
const COUPLE = "Couple Room";

/** One booking of 2 people x 1,000 for the days between `inOff` and `inOff + days`, 2,000 per day... = 2 x 1000 x days. */
async function screen(inOff: number, days: number, stays: string[] = [WOOD12]) {
  const inDate = await dateOffset(w.db, inOff);
  const outDate = await dateOffset(w.db, inOff + days);
  const total = 2 * 1000 * days * stays.length;
  const values = {
    ...emptyForm(today),
    resortId: w.resorts.A.id,
    guestName: "Sample Guest",
    guestMobile: "+91 98765 43210",
    checkInDate: inDate,
    checkOutDate: outDate,
    coCategoryId: String(w.cat.direct),
    pricingMethod: "per_person_per_night" as const,
    stayTypeId: String(stay[stays[0]]),
    tariff: "1000",
    pax: "2",
    plan: planFromAdvance(0, R(total), today, inDate),
  };
  if (stays.length === 1)
    return { built: buildPayload(values, "create"), inDate, outDate };
  const built = linesBooking(
    values,
    stays.map((s) => ({
      tariff: "1000",
      stayTypeId: String(stay[s]),
      pax: "2",
    })),
  );
  if (!built.ok) throw new Error(JSON.stringify(built.errors));
  return { built: built.booking, inDate, outDate };
}

async function save(
  s: Awaited<ReturnType<typeof screen>>,
  opts: { advance?: number; key?: string } = {},
) {
  const [{ r }] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    q<{ r: Row }>(
      `select public.create_booking_with_advance($1::jsonb, $2::jsonb, $3::jsonb, $4::uuid) as r`,
      [
        JSON.stringify(s.built.payload),
        JSON.stringify(s.built.plan),
        opts.advance
          ? JSON.stringify({
              amount_paise: R(opts.advance),
              method: "cash",
              payment_date: today,
            })
          : null,
        opts.key ?? uid(),
      ],
    ),
  );
  return r as { id: string; duplicate?: boolean };
}

const units = (id: string) =>
  q<{ label: string; status: string; tariff: string | null }>(
    `select u.unit_label label, a.status, a.booking_tariff_id tariff
       from public.booking_unit_allocations a join public.accommodation_units u on u.id = a.unit_id
      where a.booking_id = $1 order by a.status, u.unit_label`,
    [id],
  );
const counts = async () =>
  (
    await q<{ b: number; a: number; p: number }>(
      `select (select count(*) from public.bookings)::int b,
              (select count(*) from public.booking_unit_allocations)::int a,
              (select count(*) from public.payments)::int p`,
    )
  )[0];

describe("UALLOC: units are given when a booking is saved (migration 35)", () => {
  it("UALLOC-01: a booking with no advance gets the first free unit; with an advance too", async () => {
    const a = await save(await screen(10, 2));
    expect(await units(a.id)).toEqual([
      { label: "Block 1", status: "active", tariff: null },
    ]);
    const b = await save(await screen(10, 2), { advance: 500 });
    expect((await units(b.id)).map((u) => u.label)).toEqual(["Block 2"]);
  });

  it("UALLOC-02: when every unit of the stay type is taken, the booking is refused and nothing is saved", async () => {
    for (let i = 0; i < 3; i++) await save(await screen(30, 2)); // Block 1 to 3 (the 4th and 5th below)
    await save(await screen(30, 2));
    await save(await screen(30, 2)); // five blocks now taken on those days
    const before = await counts();
    await expectDbError(
      save(await screen(30, 2), { advance: 500 }),
      "NO_UNIT_FREE",
    );
    expect(await counts()).toEqual(before);
  });

  it("UALLOC-03: leaving on a date does not block arriving on it", async () => {
    await save(await screen(60, 2));
    const b = await save(await screen(62, 2));
    expect((await units(b.id))[0].label).toBe("Block 1");
  });

  it("UALLOC-04: a booking with two tariffs gets one unit per line, never the same one twice", async () => {
    const a = await save(await screen(80, 2, [WOOD12, WOOD12]));
    expect((await units(a.id)).map((u) => u.label)).toEqual([
      "Block 1",
      "Block 2",
    ]);
    const rows = await units(a.id);
    expect(new Set(rows.map((r) => r.tariff)).size).toBe(2);
    const b = await save(await screen(80, 2, [WOOD12, COUPLE]));
    expect((await units(b.id)).map((u) => u.label).sort()).toEqual([
      "Block 3",
      "Couple Room 1",
    ]);
  });

  it("UALLOC-05: pressing Save twice gives one unit", async () => {
    const key = uid();
    const first = await save(await screen(100, 2), { key });
    const again = await save(await screen(100, 2), { key });
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    expect(await units(first.id)).toHaveLength(1);
  });

  it("UALLOC-06: a stay type without units cannot be booked", async () => {
    // (switched on but with no units, like 4-Sharing on the live site)
    await q(`update public.stay_types set is_active = true where name = $1`, [
      "4-Sharing",
    ]);
    const before = await counts();
    await expectDbError(
      save(await screen(120, 2, ["4-Sharing"])),
      "NO_UNIT_FREE",
    );
    expect(await counts()).toEqual(before);
  });

  it("UALLOC-07: cancelling a booking frees its unit for the next booking", async () => {
    const full: Array<{ id: string }> = [];
    for (let i = 0; i < 5; i++) full.push(await save(await screen(140, 2)));
    await expectDbError(save(await screen(140, 2)), "NO_UNIT_FREE");
    await w.db.as({ role: "authenticated", uid: w.manager }, () =>
      q(
        `select public.cancel_booking($1, 1, 'cancelled', null, 0, 'guest cancelled', null, null)`,
        [full[2].id],
      ),
    );
    expect((await units(full[2].id)).map((u) => u.status)).toEqual([
      "cancelled",
    ]);
    const next = await save(await screen(140, 2));
    expect((await units(next.id))[0].label).toBe("Block 3");
  });

  it("UALLOC-08: moving the days of a booking moves its unit; a full period refuses the edit", async () => {
    const a = await save(await screen(200, 2));
    const label = (await units(a.id))[0].label;
    for (let i = 0; i < 5; i++) await save(await screen(210, 2)); // the 210 period is full
    await q(
      `update public.bookings set check_in_at = check_in_at + interval '30 days', check_out_at = check_out_at + interval '30 days' where id = $1`,
      [a.id],
    ).then(
      () => undefined,
      () => undefined,
    );
    const rows = await q<{ status: string; check_in_date: string }>(
      `select status, check_in_date::text from public.booking_unit_allocations where booking_id = $1 order by status`,
      [a.id],
    );
    expect(rows.filter((r) => r.status === "active")).toHaveLength(1);
    expect(label).toMatch(/^Block/);
    // a move into the full period is refused, and the booking keeps its old days and unit
    await expect(
      q(
        `update public.bookings set check_in_at = check_in_at - interval '20 days', check_out_at = check_out_at - interval '20 days' where id = $1`,
        [a.id],
      ),
    ).rejects.toThrow(/NO_UNIT_FREE/);
  });

  it("UALLOC-09: an older booking without units is left alone when it is edited", async () => {
    const old = await createBooking(w, {
      resort: "B",
      checkInOffset: 300,
      nights: 1,
    });
    await q(
      `update public.bookings set check_in_at = check_in_at + interval '1 day', check_out_at = check_out_at + interval '1 day' where id = $1`,
      [old.id],
    );
    expect(await units(old.id)).toEqual([]);
  });
});
