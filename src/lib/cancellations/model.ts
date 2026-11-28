/**
 * Cancellations, refunds and revenue, as plain functions (no Next.js, no database) so the sums are tested.
 * Money is whole paise; dates are plain India dates ("2026-11-28").
 *
 *   received  money recorded against the booking (approved and still waiting)
 *   charge    what the resort agreed to keep (the booking's amount due once cancelled)
 *   refunded  approved refunds
 *   to refund what is still owed to the guest: received - charge - refunded
 *   kept      what the resort keeps of the money it received
 *
 * A booking's revenue is its amount due: the full amount while it stands, only the charge once it is cancelled.
 */
import { addDays, presetRange } from "@/lib/dashboard/filters";
import { formatDisplayDate, isIsoDate, type IsoDate } from "@/lib/dates";

export const PERIODS = [
  "this-week",
  "this-month",
  "last-month",
  "this-year",
  "custom",
  "all",
] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_LABELS: Record<Period, string> = {
  "this-week": "This week",
  "this-month": "This month",
  "last-month": "Last month",
  "this-year": "This year",
  custom: "Custom",
  all: "All dates",
};

export const GROUPS = ["week", "month", "year"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABELS: Record<Group, string> = {
  week: "Week",
  month: "Month",
  year: "Year",
};

export interface CancellationFilter {
  period: Period;
  group: Group;
  from: IsoDate | null;
  to: IsoDate | null;
  /** plain-English reason the address was not used as given */
  problem: string | null;
}

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

export function parseCancellationFilter(
  params: Params,
  today: IsoDate,
): CancellationFilter {
  const period =
    PERIODS.find((p) => p === first(params.period)) ?? "this-month";
  const group = GROUPS.find((g) => g === first(params.group)) ?? "week";
  let from: IsoDate | null = null;
  let to: IsoDate | null = null;
  let problem: string | null = null;
  if (period === "this-week") ({ from, to } = presetRange("week", today));
  else if (period === "this-month")
    ({ from, to } = presetRange("month", today));
  else if (period === "this-year") ({ from, to } = presetRange("year", today));
  else if (period === "last-month") {
    const start = presetRange("month", today).from;
    ({ from, to } = presetRange("month", addDays(start, -1)));
  } else if (period === "custom") {
    const a = first(params.from) || null;
    const b = first(params.to) || null;
    if ((a && !isIsoDate(a)) || (b && !isIsoDate(b)) || (a && b && b < a))
      problem = "Those dates cannot be used, so all dates are shown.";
    else [from, to] = [a, b];
  }
  return { period, group, from, to, problem };
}

export interface CancelledInput {
  id: string;
  code: string;
  guestName: string;
  status: "cancelled" | "no_show";
  cancelledOn: IsoDate;
  bookingPaise: number;
  chargePaise: number;
  reason: string | null;
  approvedPaise: number;
  waitingPaise: number;
  refundedPaise: number;
}

export type Outcome = "refunded" | "to_refund" | "no_refund" | "unpaid";
export const OUTCOME_LABELS: Record<Outcome, string> = {
  refunded: "Refunded",
  to_refund: "Refund to be paid",
  no_refund: "No refund",
  unpaid: "Charge not paid",
};

export interface CancelledRow extends CancelledInput {
  receivedPaise: number;
  toRefundPaise: number;
  keptPaise: number;
  /** part of the charge that was never received (older records) */
  unpaidPaise: number;
  outcome: Outcome;
}

export function cancelledRow(x: CancelledInput): CancelledRow {
  const received = x.approvedPaise + x.waitingPaise;
  const agreed = Math.max(received - x.chargePaise, 0);
  const toRefund = Math.max(agreed - x.refundedPaise, 0);
  const unpaid = Math.max(x.chargePaise - received, 0);
  return {
    ...x,
    receivedPaise: received,
    toRefundPaise: toRefund,
    keptPaise: Math.max(received - Math.max(agreed, x.refundedPaise), 0),
    unpaidPaise: unpaid,
    outcome:
      toRefund > 0
        ? "to_refund"
        : x.refundedPaise > 0
          ? "refunded"
          : unpaid > 0
            ? "unpaid"
            : "no_refund",
  };
}

export interface Totals {
  cancellations: number;
  withRefund: number;
  noRefund: number;
  bookingPaise: number;
  receivedPaise: number;
  refundedPaise: number;
  toRefundPaise: number;
  keptPaise: number;
}

export function totalsOf(rows: readonly CancelledRow[]): Totals {
  const sum = (pick: (r: CancelledRow) => number) =>
    rows.reduce((total, r) => total + pick(r), 0);
  const withRefund = rows.filter(
    (r) => r.refundedPaise > 0 || r.toRefundPaise > 0,
  ).length;
  return {
    cancellations: rows.length,
    withRefund,
    noRefund: rows.length - withRefund,
    bookingPaise: sum((r) => r.bookingPaise),
    receivedPaise: sum((r) => r.receivedPaise),
    refundedPaise: sum((r) => r.refundedPaise),
    toRefundPaise: sum((r) => r.toRefundPaise),
    keptPaise: sum((r) => r.keptPaise),
  };
}

export interface PeriodRow extends Totals {
  /** first day of the week, month or year */
  start: IsoDate;
  label: string;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The week (Monday to Sunday), month or year a date falls in. */
export function periodOf(
  date: IsoDate,
  group: Group,
): { start: IsoDate; label: string } {
  if (group === "week") {
    const { from, to } = presetRange("week", date);
    return {
      start: from,
      label: `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`,
    };
  }
  const [y, m] = date.split("-");
  return group === "month"
    ? { start: `${y}-${m}-01`, label: `${MONTHS[Number(m) - 1]} ${y}` }
    : { start: `${y}-01-01`, label: y };
}

/** One line per week, month or year that has cancellations, newest first (by cancellation date). */
export function byPeriod(
  rows: readonly CancelledRow[],
  group: Group,
): PeriodRow[] {
  const groups = new Map<string, { label: string; rows: CancelledRow[] }>();
  for (const r of rows) {
    const p = periodOf(r.cancelledOn, group);
    const g = groups.get(p.start) ?? { label: p.label, rows: [] };
    g.rows.push(r);
    groups.set(p.start, g);
  }
  return [...groups]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([start, g]) => ({ start, label: g.label, ...totalsOf(g.rows) }));
}
