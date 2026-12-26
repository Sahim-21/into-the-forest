/**
 * Migration 29: a booking and its advance are saved together, against the REAL database rules, with the payload the Add
 * Booking screen builds. Expected values by hand. ADVDB-..
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { buildPayload, emptyForm } from "@/lib/bookings/form";
import { linesBooking, planFromAdvance } from "@/lib/bookings/new-booking";

let w: World;
const R = (rupees: number) => rupees * 100;
let today = "";
let inDate = "";
let outDate = "";
type Row = Record<string, unknown>;
const q = <T = Row>(sql: string, p?: unknown[]) => w.db.q<T>(sql, p);

/** 2 people x 1,500 x 2 days = 6,000; or, with a second tariff of 4 x 1,200, 15,600. */
function screen(several: boolean, advance: number) {
  const total = several ? 15600 : 6000;
  const values = {
    ...emptyForm(today),
    resortId: w.resorts.A.id,
    guestName: "Sample Guest",
    guestMobile: "+91 98765 43210",
    checkInDate: inDate,
    checkOutDate: outDate,
    coCategoryId: String(w.cat.direct),
    pricingMethod: "per_person_per_night" as const,
    stayTypeId: String(w.stayTypeId),
    tariff: "1500",
    pax: "2",
    plan: planFromAdvance(R(advance), R(total - advance), today, inDate),
  };
  if (!several) return buildPayload(values, "create");
  const built = linesBooking(values, [
    { tariff: "1500", stayTypeId: String(w.stayTypeId), pax: "2" },
    { tariff: "1200", stayTypeId: String(w.stayTypeId), pax: "4" },
  ]);
  if (!built.ok) throw new Error(JSON.stringify(built.errors));
  return built.booking;
}

async function save(
  booking: ReturnType<typeof screen>,
  paid: number,
  key = uid(),
  over: Row = {},
) {
  const [{ r }] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    q<{ r: Row }>(
      `select public.create_booking_with_advance($1::jsonb, $2::jsonb, $3::jsonb, $4::uuid) as r`,
      [
        JSON.stringify(booking.payload),
        JSON.stringify(booking.plan),
        JSON.stringify({
          amount_paise: R(paid),
          method: "cash",
          payment_date: today,
          ...over,
        }),
        key,
      ],
    ),
  );
  return r as { id: string; duplicate: boolean };
}

// these tests are about money: every test saves on the same days, so the units are handed back after each one
const releaseUnits = () =>
  q(
    `update public.booking_unit_allocations set status = 'cancelled' where status = 'active'`,
  );
afterEach(releaseUnits);

const counts = async () => {
  const [c] = await q<{ b: number; p: number }>(
    `select (select count(*) from public.bookings)::int b, (select count(*) from public.payments)::int p`,
  );
  return [c.b, c.p];
};

const money = async (id: string) => {
  const [m] = await q<Row>(
    `select approved_paise, waiting_paise, pending_paise from public.booking_financials where booking_id = $1`,
    [id],
  );
  return [m.approved_paise, m.waiting_paise, m.pending_paise].map(Number);
};

beforeAll(async () => {
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  inDate = await dateOffset(w.db, 5);
  outDate = await dateOffset(w.db, 7);
});

describe("booking and advance in one step (ADVDB-..)", () => {
  it("ADVDB-01: one call makes the booking and counts the advance at once", async () => {
    const { id } = await save(screen(false, 2000), 2000);
    expect(await money(id)).toEqual([R(2000), 0, R(4000)]);
  });

  it("ADVDB-02: the same with several tariffs, and a full payment leaves nothing pending", async () => {
    const a = await save(screen(true, 5000), 5000);
    expect(await money(a.id)).toEqual([R(5000), 0, R(10600)]);
    await releaseUnits();
    const b = await save(screen(true, 15600), 15600);
    expect(await money(b.id)).toEqual([R(15600), 0, 0]);
  });

  it("ADVDB-03: pressing Save twice makes one booking and one payment", async () => {
    const before = await counts();
    const key = uid();
    const first = await save(screen(false, 1000), 1000, key);
    const again = await save(screen(false, 1000), 1000, key);
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    expect(await counts()).toEqual([before[0] + 1, before[1] + 1]);
  });

  it("ADVDB-04: if the money is refused, no booking is made either", async () => {
    const before = await counts();
    // UPI without choosing the app
    await expectDbError(
      save(screen(false, 1000), 1000, uid(), { method: "upi" }),
      "INVALID_INPUT",
    );
    // a cheque needs a file
    await expectDbError(
      save(screen(false, 1000), 1000, uid(), { method: "cheque" }),
      "PROOF_REQUIRED",
    );
    await expectDbError(
      save(screen(true, 1000), 99999, uid()),
      "INVALID_INPUT",
    );
    expect(await counts()).toEqual(before);
  });

  it("ADVDB-05: it needs an amount and a signed-in user", async () => {
    const before = await counts();
    await expectDbError(save(screen(false, 1000), 0), "INVALID_INPUT");
    await expectDbError(
      w.db.as({ role: "anon" }, () =>
        q(
          `select public.create_booking_with_advance('{}'::jsonb, '[]'::jsonb, '{}'::jsonb, $1::uuid)`,
          [uid()],
        ),
      ),
      "permission denied",
    );
    expect(await counts()).toEqual(before);
  });
});
