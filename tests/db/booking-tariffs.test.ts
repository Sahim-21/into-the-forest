/**
 * Migration 27: one booking with several tariffs, using what the Add Booking screen builds against the REAL database
 * rules. Expected values by hand. TAR-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { emptyForm, type BookingFormValues } from "@/lib/bookings/form";
import { linesBooking, planFromAdvance } from "@/lib/bookings/new-booking";
import { buildModel, parsePdfData } from "@/lib/pdf/model";

let w: World;
const R = (rupees: number) => rupees * 100;
let today = "";
let inDate = "";
let outDate = "";
type Row = Record<string, unknown>;
const q = <T = Row>(sql: string, p?: unknown[]) => w.db.q<T>(sql, p);
const as = <T>(fn: () => Promise<T>) =>
  w.db.as({ role: "authenticated", uid: w.manager }, fn);

/** 2 people x 1,500 and 4 people x 1,200, two days: 6,000 + 9,600 = 15,600; advance 2,000. */
function screen(over: Partial<BookingFormValues> = {}) {
  const values: BookingFormValues = {
    ...emptyForm(today),
    resortId: w.resorts.A.id,
    guestName: "Sample Group",
    guestMobile: "+91 98765 43210",
    checkInDate: inDate,
    checkOutDate: outDate,
    coCategoryId: String(w.cat.direct),
    pricingMethod: "per_person_per_night",
    plan: planFromAdvance(R(2000), R(13600), today, inDate),
    ...over,
  };
  const lines = [
    { tariff: "1500", stayTypeId: String(w.stayTypeId), pax: "2" },
    { tariff: "1200", stayTypeId: String(w.stayTypeId), pax: "4" },
  ];
  return linesBooking(values, lines);
}

async function create(key = uid()) {
  const built = screen();
  if (!built.ok) throw new Error(JSON.stringify(built.errors));
  const [{ r }] = await as(() =>
    q<{ r: Row }>(
      `select public.create_booking_lines($1::jsonb, $2::jsonb, $3::uuid) as r`,
      [
        JSON.stringify(built.booking.payload),
        JSON.stringify(built.booking.plan),
        key,
      ],
    ),
  );
  return r as { id: string; duplicate: boolean };
}

beforeAll(async () => {
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  inDate = await dateOffset(w.db, 5);
  outDate = await dateOffset(w.db, 7);
});

describe("several tariffs in one booking (TAR-..)", () => {
  it("TAR-01: the booking holds the totals and one row per tariff", async () => {
    const { id } = await create();
    const [b] = await q<Row>(
      `select pax, tariff_lines, base_amount_paise, final_amount_paise, amount_due_paise, nights from public.bookings where id = $1`,
      [id],
    );
    expect([b.pax, b.tariff_lines, b.nights].map(Number)).toEqual([6, 2, 2]);
    expect(Number(b.base_amount_paise)).toBe(R(15600));
    expect(Number(b.amount_due_paise)).toBe(R(15600));
    const lines = await q<Row>(
      `select line_no, pax, tariff_per_person_paise, amount_paise, stay_type_name from public.booking_tariffs where booking_id = $1 order by line_no`,
      [id],
    );
    expect(
      lines.map((l) => [
        Number(l.pax),
        Number(l.tariff_per_person_paise),
        Number(l.amount_paise),
      ]),
    ).toEqual([
      [2, R(1500), R(6000)],
      [4, R(1200), R(9600)],
    ]);
    expect(lines.every((l) => String(l.stay_type_name).length > 0)).toBe(true);
  });

  it("TAR-02: pressing Save twice makes one booking", async () => {
    const key = uid();
    const first = await create(key);
    const again = await create(key);
    expect(again).toMatchObject({ id: first.id, duplicate: true });
  });

  it("TAR-03: its dates and amounts cannot be edited into disagreement with the lines", async () => {
    const { id } = await create();
    await expectDbError(
      as(() =>
        q(
          // with a plan that matches the new amount (9 x 1,500 x 2 = 27,000), so only the tariff check can refuse
          `select public.update_booking($1, 1, '{"pax": 9}'::jsonb, $2::jsonb, 0, 'More people')`,
          [
            id,
            JSON.stringify([
              { label: "Balance", due_date: inDate, amount_paise: R(27000) },
            ]),
          ],
        ),
      ),
      "TARIFF_LINES_MISMATCH",
    );
  });

  it("TAR-04: it can be cancelled like any booking", async () => {
    const { id } = await create();
    await as(() =>
      q(
        `select public.cancel_booking($1, 1, 'cancelled', $2::date, 0, 'Plans changed', null, '[]'::jsonb)`,
        [id, today],
      ),
    );
    const [m] = await q<Row>(
      `select due_paise, pending_paise from public.booking_financials where booking_id = $1`,
      [id],
    );
    expect([Number(m.due_paise), Number(m.pending_paise)]).toEqual([0, 0]);
  });

  it("TAR-05: the PDF lists every tariff", async () => {
    const { id } = await create();
    const [{ r }] = await as(() =>
      q<{ r: unknown }>(`select public.pdf_booking_data($1) as r`, [id]),
    );
    const model = buildModel(parsePdfData(r), {
      version: 1,
      generatedAt: new Date(),
    });
    const text = JSON.stringify(model);
    expect(text).toContain("2 × ₹1,500 × 2 days");
    expect(text).toContain("4 × ₹1,200 × 2 days");
    expect(text).toContain("₹15,600");
  });

  it("TAR-06: an incomplete line, or a plan that does not add up, is caught before saving", () => {
    const incomplete = linesBooking(
      {
        ...emptyForm(today),
        resortId: w.resorts.A.id,
        guestName: "Sample Group",
        guestMobile: "+91 98765 43210",
        checkInDate: inDate,
        checkOutDate: outDate,
        coCategoryId: String(w.cat.direct),
        pricingMethod: "per_person_per_night",
      },
      [
        { tariff: "1500", stayTypeId: "1", pax: "2" },
        { tariff: "", stayTypeId: "", pax: "" },
      ],
    );
    expect(incomplete).toMatchObject({
      ok: false,
      errors: { lines: expect.stringContaining("every tariff") },
    });
    expect(
      screen({ plan: planFromAdvance(0, R(100), today, inDate) }),
    ).toMatchObject({ ok: false, errors: { plan: expect.any(String) } });
  });
});
