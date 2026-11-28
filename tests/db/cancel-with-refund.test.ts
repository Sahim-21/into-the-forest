/**
 * The cancel screen against the REAL database functions: the charge it sends (money received less the refund) and the
 * single plan row the server builds are accepted, and the figures come out as agreed. Expected values by hand. CWR-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { refundSplit } from "@/lib/bookings/cancel";
import {
  buildPayload,
  emptyForm,
  paiseText,
  type BookingFormValues,
} from "@/lib/bookings/form";
import { isPlanPreview, planNeed } from "@/lib/bookings/plan";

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

/** A 15,000 booking (6 people x 2,500) with an advance of `received` rupees, recorded and approved. */
async function bookingWithAdvance(received: number) {
  const v: BookingFormValues = {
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
    pax: "6",
    pricingMethod: "per_person_per_stay",
    tariff: "2500",
    plan: [
      { label: "Advance", dueDate: today, amount: String(received) },
      { label: "Balance", dueDate: later, amount: String(15000 - received) },
    ],
  };
  const { payload, plan } = buildPayload(v, "create");
  const booking = await call(
    `select public.create_booking($1::jsonb, $2::jsonb, $3::uuid) as r`,
    [JSON.stringify(payload), JSON.stringify(plan), uid()],
  );
  const id = String(booking.id);
  const payment = await call(
    `select public.add_payment($1::jsonb, '[]'::jsonb, $2::uuid) as r`,
    [
      JSON.stringify({
        booking_id: id,
        amount_paise: R(received),
        method: "cash",
        payment_date: today,
      }),
      uid(),
    ],
  );
  await call(`select public.approve_payment($1, 1) as r`, [payment.id]);
  return id;
}

/** What the screen and the server action do: split the money, then plan whatever is left of the charge. */
async function cancel(
  id: string,
  kind: "cancelled" | "no_show",
  received: number,
  refund: string,
) {
  const split = refundSplit(refund, R(received), R(15000));
  if (!split.ok) throw new Error(split.problem);
  const preview = await call(`select public.plan_preview($1, $2) as r`, [
    id,
    split.keptPaise,
  ]);
  if (!isPlanPreview(preview)) throw new Error("bad preview");
  const toPlan = planNeed(preview, 0).rowsMustTotalPaise;
  const rows =
    toPlan > 0
      ? [
          {
            label: "Cancellation charge",
            due_date: preview.today,
            amount_paise: R(Number(paiseText(toPlan))),
          },
        ]
      : [];
  const [{ version }] = await q<{ version: number }>(
    `select version from public.bookings where id = $1`,
    [id],
  );
  await call(
    `select public.cancel_booking($1, $2, $3::public.booking_status, $4::date, $5, 'Plans changed', 'Plans changed', $6::jsonb) as r`,
    [id, version, kind, today, split.keptPaise, JSON.stringify(rows)],
  );
  return split;
}

const money = async (id: string) => {
  const [m] = await q<Row>(
    `select due_paise, pending_paise, refunds_approved_paise, refund_due_paise from public.booking_financials where booking_id = $1`,
    [id],
  );
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Number(v)]));
};

beforeAll(async () => {
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  later = await dateOffset(w.db, 5);
});

/** the one-step function: cancel (keeping `kept`) and record `refunded` together, planned as the server plans it */
async function oneStep(
  id: string,
  kept: number,
  refunded: number,
  key: string,
  over: Row = {},
) {
  const preview = await call(`select public.plan_preview($1, $2) as r`, [
    id,
    R(kept),
  ]);
  if (!isPlanPreview(preview)) throw new Error("bad preview");
  const toPlan = planNeed(preview, 0).rowsMustTotalPaise;
  const rows =
    toPlan > 0
      ? [
          {
            label: "Cancellation charge",
            due_date: preview.today,
            amount_paise: toPlan,
          },
        ]
      : [];
  return call(
    `select public.cancel_with_refund($1, 1, 'cancelled', $2::date, $3, 'Plans changed', null, $4::jsonb, $5::jsonb, $6::uuid) as r`,
    [
      id,
      today,
      R(kept),
      JSON.stringify(rows),
      JSON.stringify({
        amount_paise: R(refunded),
        method: "cash",
        refund_date: today,
        ...over,
      }),
      key,
    ],
  );
}

const state = async (id: string) => {
  const [b] = await q<Row>(
    `select status, (select count(*) from public.refunds r where r.booking_id = b.id)::int as refunds from public.bookings b where b.id = $1`,
    [id],
  );
  return [b.status, b.refunds];
};

describe("cancel and refund in one step (CWR-05..)", () => {
  it("CWR-05: one call cancels the booking and records the refund, counted at once", async () => {
    const id = await bookingWithAdvance(3000);
    await oneStep(id, 1000, 2000, uid());
    expect(await state(id)).toEqual(["cancelled", 1]);
    expect(await money(id)).toEqual({
      due_paise: R(1000),
      pending_paise: 0,
      refunds_approved_paise: R(2000),
      refund_due_paise: 0,
    });
  });

  it("CWR-06: pressing the button twice refunds once", async () => {
    const id = await bookingWithAdvance(3000);
    const key = uid();
    const first = await oneStep(id, 1000, 2000, key);
    const again = await oneStep(id, 1000, 2000, key);
    expect(again).toMatchObject({
      refund_id: first.refund_id,
      duplicate: true,
    });
    expect(await state(id)).toEqual(["cancelled", 1]);
  });

  it("CWR-07: if the refund is refused, the booking is not cancelled either", async () => {
    const id = await bookingWithAdvance(3000);
    await expectDbError(oneStep(id, 0, 5000, uid()), "REFUND_TOO_LARGE");
    await expectDbError(
      oneStep(id, 1000, 2000, uid(), { method: "upi" }),
      "INVALID_INPUT", // no payment app chosen
    );
    expect(await state(id)).toEqual(["confirmed", 0]);
  });

  it("CWR-08: it needs a refund amount and a signed-in user", async () => {
    const id = await bookingWithAdvance(3000);
    await expectDbError(oneStep(id, 3000, 0, uid()), "INVALID_INPUT");
    await expectDbError(
      w.db.as({ role: "anon" }, () =>
        q(
          `select public.cancel_with_refund($1, 1, 'cancelled', $2::date, 0, 'Plans changed', null, '[]'::jsonb, '{}'::jsonb, $3::uuid)`,
          [id, today, uid()],
        ),
      ),
      "permission denied",
    );
    expect(await state(id)).toEqual(["confirmed", 0]);
  });
});

describe("cancel by saying what is refunded (CWR-01..)", () => {
  it("CWR-01: 3,000 received, 2,000 refunded: the resort keeps 1,000 and nothing is pending", async () => {
    const id = await bookingWithAdvance(3000);
    await cancel(id, "cancelled", 3000, "2000");
    expect(await money(id)).toMatchObject({
      due_paise: R(1000),
      pending_paise: 0,
      refund_due_paise: R(2000),
    });
    const refund = await call(
      `select public.add_refund($1::jsonb, '[]'::jsonb, $2::uuid) as r`,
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
    await call(`select public.approve_refund($1, 1) as r`, [refund.id]);
    expect(await money(id)).toEqual({
      due_paise: R(1000),
      pending_paise: 0,
      refunds_approved_paise: R(2000),
      refund_due_paise: 0,
    });
  });

  it("CWR-02: no refund: the resort keeps all 3,000", async () => {
    const id = await bookingWithAdvance(3000);
    await cancel(id, "cancelled", 3000, "0");
    expect(await money(id)).toEqual({
      due_paise: R(3000),
      pending_paise: 0,
      refunds_approved_paise: 0,
      refund_due_paise: 0,
    });
  });

  it("CWR-03: everything refunded: nothing is kept", async () => {
    const id = await bookingWithAdvance(3000);
    await cancel(id, "cancelled", 3000, "3000");
    expect(await money(id)).toMatchObject({
      due_paise: 0,
      pending_paise: 0,
      refund_due_paise: R(3000),
    });
  });

  it("CWR-04: a no-show below the full amount is accepted with the same reason", async () => {
    const id = await bookingWithAdvance(3000);
    await cancel(id, "no_show", 3000, "500");
    expect(await money(id)).toMatchObject({
      due_paise: R(2500),
      pending_paise: 0,
    });
  });
});
