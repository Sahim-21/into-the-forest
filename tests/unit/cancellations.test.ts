import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CancellationsView } from "@/components/app/cancellations/cancellations-view";
import { refundSplit } from "@/lib/bookings/cancel";
import {
  byPeriod,
  cancelledRow,
  parseCancellationFilter,
  totalsOf,
  type CancelledInput,
} from "@/lib/cancellations/model";

const R = (rupees: number) => rupees * 100;
const TODAY = "2026-11-28"; // a Saturday

const input = (over: Partial<CancelledInput> = {}): CancelledInput => ({
  id: "b1",
  code: "ITF-2026-000001",
  guestName: "Sample Guest",
  status: "cancelled",
  cancelledOn: "2026-11-25",
  bookingPaise: R(15000),
  chargePaise: R(1000),
  reason: "Plans changed",
  approvedPaise: R(3000),
  waitingPaise: 0,
  refundedPaise: R(2000),
  ...over,
});

describe("the cancel screen's sum", () => {
  it("15,000 booking, 3,000 received: refund 2,000 keeps 1,000; no refund keeps 3,000", () => {
    expect(refundSplit("2000", R(3000), R(15000))).toEqual({
      ok: true,
      refundPaise: R(2000),
      keptPaise: R(1000),
    });
    expect(refundSplit("0", R(3000), R(15000))).toMatchObject({
      keptPaise: R(3000),
    });
  });

  it("must be typed, and cannot exceed what was received", () => {
    expect(refundSplit("", R(3000), R(15000)).ok).toBe(false);
    expect(refundSplit("3001", R(3000), R(15000)).ok).toBe(false);
    expect(refundSplit("abc", R(3000), R(15000)).ok).toBe(false);
  });

  it("an overpaid booking must give the extra back", () => {
    expect(refundSplit("0", R(6000), R(5000)).ok).toBe(false);
    expect(refundSplit("1000", R(6000), R(5000))).toMatchObject({
      keptPaise: R(5000),
    });
  });
});

describe("one cancelled booking", () => {
  it("refund paid", () => {
    expect(cancelledRow(input())).toMatchObject({
      receivedPaise: R(3000),
      keptPaise: R(1000),
      toRefundPaise: 0,
      outcome: "refunded",
    });
  });

  it("refund agreed but not yet paid", () => {
    expect(cancelledRow(input({ refundedPaise: 0 }))).toMatchObject({
      toRefundPaise: R(2000),
      keptPaise: R(1000),
      outcome: "to_refund",
    });
  });

  it("no refund", () => {
    expect(
      cancelledRow(input({ chargePaise: R(3000), refundedPaise: 0 })),
    ).toMatchObject({ keptPaise: R(3000), outcome: "no_refund" });
  });

  it("an older record whose charge was never received keeps only what came in", () => {
    expect(
      cancelledRow(
        input({ chargePaise: R(1000), approvedPaise: 0, refundedPaise: 0 }),
      ),
    ).toMatchObject({ keptPaise: 0, unpaidPaise: R(1000), outcome: "unpaid" });
  });
});

describe("totals and periods", () => {
  const rows = [
    cancelledRow(input()),
    cancelledRow(
      input({
        id: "b2",
        cancelledOn: "2026-11-23",
        chargePaise: R(500),
        approvedPaise: R(500),
        refundedPaise: 0,
      }),
    ),
    cancelledRow(input({ id: "b3", cancelledOn: "2026-10-31" })),
  ];

  it("counts every cancellation, with and without a refund", () => {
    expect(totalsOf(rows)).toMatchObject({
      cancellations: 3,
      withRefund: 2,
      noRefund: 1,
      bookingPaise: R(45000),
      refundedPaise: R(4000),
      keptPaise: R(2500),
    });
  });

  it("groups by week (Monday to Sunday), month and year, newest first", () => {
    const weeks = byPeriod(rows, "week");
    expect(weeks.map((w) => [w.start, w.cancellations])).toEqual([
      ["2026-11-23", 2],
      ["2026-10-26", 1],
    ]);
    expect(byPeriod(rows, "month").map((m) => m.label)).toEqual([
      "November 2026",
      "October 2026",
    ]);
    expect(byPeriod(rows, "year")).toHaveLength(1);
  });

  it("opens on this month, counted by week; other periods can be chosen", () => {
    expect(parseCancellationFilter({}, TODAY)).toMatchObject({
      period: "this-month",
      group: "week",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(
      parseCancellationFilter({ period: "this-week" }, TODAY),
    ).toMatchObject({ from: "2026-11-23", to: "2026-11-29" });
    expect(
      parseCancellationFilter({ period: "last-month" }, TODAY),
    ).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(parseCancellationFilter({ period: "all" }, TODAY).from).toBeNull();
    expect(
      parseCancellationFilter(
        { period: "custom", from: "2026-02-10", to: "2026-02-01" },
        TODAY,
      ).problem,
    ).toContain("cannot be used");
  });

  it("the page shows totals, the period table and every booking, with or without refund", () => {
    const out = renderToStaticMarkup(
      h(CancellationsView, {
        f: parseCancellationFilter({}, TODAY),
        list: { ok: true, data: rows },
      }),
    );
    const t = out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(t).toContain("2 with refund · 1 no refund");
    expect(t).toContain("No refund");
    expect(t).toContain("Refunded");
    expect(out).toContain('href="/refunds/records"');
    expect(out).toContain('href="/bookings/b2"');
  });
});
