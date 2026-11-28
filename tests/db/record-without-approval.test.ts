/**
 * Migration 26 against the real database rules: a payment or refund recorded by the app counts at once, and UPI and
 * card need no screenshot (cheques still do). Expected values by hand. REC-A..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { buildPayload, emptyForm } from "@/lib/bookings/form";

let w: World;
const R = (rupees: number) => rupees * 100;
let today = "";
let later = "";
type Row = Record<string, unknown>;
const q = <T = Row>(sql: string, p?: unknown[]) => w.db.q<T>(sql, p);
const as = <T>(fn: () => Promise<T>) =>
  w.db.as({ role: "authenticated", uid: w.manager }, fn);
const call = async (sql: string, p: unknown[]) => {
  const [{ r }] = await as(() => q<{ r: Row }>(sql, p));
  return r;
};

async function booking() {
  const { payload, plan } = buildPayload(
    {
      ...emptyForm(today),
      resortId: w.resorts.A.id,
      guestName: "Asha Verma",
      guestMobile: "+91 98765 43210",
      stayTypeId: String(w.stayTypeId),
      checkInDate: later,
      checkOutDate: later,
      checkInTime: "09:00",
      checkOutTime: "18:00",
      coCategoryId: String(w.cat.direct),
      pax: "2",
      pricingMethod: "per_person_per_stay",
      tariff: "2500",
      plan: [{ label: "Balance", dueDate: later, amount: "5000" }],
    },
    "create",
  );
  const r = await call(
    `select public.create_booking($1::jsonb, $2::jsonb, $3::uuid) as r`,
    [JSON.stringify(payload), JSON.stringify(plan), uid()],
  );
  return String(r.id);
}

const upiApp = async () =>
  (
    await q<{ id: number }>(
      `select id from public.payment_providers where method = 'upi' and name <> 'Other' order by id limit 1`,
    )
  )[0].id;

const pay = async (
  fn: "record_payment" | "add_payment",
  bookingId: string,
  over: Row = {},
  key = uid(),
) =>
  call(`select public.${fn}($1::jsonb, '[]'::jsonb, $2::uuid) as r`, [
    JSON.stringify({
      booking_id: bookingId,
      amount_paise: R(2000),
      method: "upi",
      provider_id: await upiApp(),
      payment_date: today,
      ...over,
    }),
    key,
  ]);

const money = async (id: string) => {
  const [m] = await q<Row>(
    `select approved_paise, waiting_paise, pending_paise, refunds_approved_paise from public.booking_financials where booking_id = $1`,
    [id],
  );
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Number(v)]));
};

beforeAll(async () => {
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  later = await dateOffset(w.db, 5);
});

describe("record without approval (REC-A..)", () => {
  it("REC-A1: a UPI payment without a screenshot counts at once", async () => {
    const id = await booking();
    await pay("record_payment", id);
    expect(await money(id)).toMatchObject({
      approved_paise: R(2000),
      waiting_paise: 0,
      pending_paise: R(3000),
    });
  });

  it("REC-A2: pressing Save twice records one payment", async () => {
    const id = await booking();
    const key = uid();
    await pay("record_payment", id, {}, key);
    const again = await pay("record_payment", id, {}, key);
    expect(again.duplicate).toBe(true);
    expect((await money(id)).approved_paise).toBe(R(2000));
  });

  it("REC-A3: a cheque still needs a file", async () => {
    const id = await booking();
    await expectDbError(
      pay("record_payment", id, {
        method: "cheque",
        provider_id: null,
        reference_number: "000123",
      }),
      "PROOF_REQUIRED",
    );
    expect((await money(id)).approved_paise).toBe(0);
  });

  it("REC-A4: a refund recorded after a cancellation counts at once", async () => {
    const id = await booking();
    await pay("record_payment", id);
    await call(
      `select public.cancel_booking($1, 1, 'cancelled', $2::date, 0, 'Plans changed', null, '[]'::jsonb) as r`,
      [id, today],
    );
    await call(
      `select public.record_refund($1::jsonb, '[]'::jsonb, $2::uuid) as r`,
      [
        JSON.stringify({
          booking_id: id,
          amount_paise: R(2000),
          method: "cash",
          refund_date: today,
          reason: "Booking cancelled",
        }),
        uid(),
      ],
    );
    expect(await money(id)).toMatchObject({
      refunds_approved_paise: R(2000),
      pending_paise: 0,
    });
  });
});
