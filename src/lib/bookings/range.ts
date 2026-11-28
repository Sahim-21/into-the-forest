/**
 * The date range at the top of the Bookings list. It opens on this month (1st to last day) by check-in date, and can
 * be changed. A search by name, mobile or booking number looks at all dates, so an older booking never seems lost.
 * Pure and unit-tested. It only decides which dates to ask for; the filtering itself is unchanged (`list.ts`).
 */
import {
  listHref,
  parseBookingFilter,
  type BookingFilter,
} from "@/lib/bookings/list";
import { presetRange } from "@/lib/dashboard/filters";
import type { IsoDate } from "@/lib/dates";

export const LIST_RANGES = [
  "this-month",
  "next-month",
  "last-month",
  "custom",
  "all",
] as const;
export type ListRange = (typeof LIST_RANGES)[number];
export const LIST_RANGE_LABELS: Record<ListRange, string> = {
  "this-month": "This month",
  "next-month": "Next month",
  "last-month": "Last month",
  custom: "Custom",
  all: "All dates",
};
const OFFSET = {
  "last-month": -1,
  "this-month": 0,
  "next-month": 1,
} as const;

/** The first and last day of the month `offset` months away from the month of `today`. */
export function monthRange(
  today: IsoDate,
  offset: number,
): { from: IsoDate; to: IsoDate } {
  const [y, m] = today.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  return presetRange("month", first.toISOString().slice(0, 10));
}

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

export function parseListFilter(
  params: Params,
  today: IsoDate,
): { f: BookingFilter; range: ListRange } {
  const asked = LIST_RANGES.find((r) => r === first(params.range));
  // an address that carries its own dates (and no range) is a custom range
  const range: ListRange =
    asked ?? (first(params.from) || first(params.to) ? "custom" : "this-month");
  const dates =
    range === "custom"
      ? { from: first(params.from), to: first(params.to) }
      : range === "all"
        ? { from: undefined, to: undefined }
        : monthRange(today, OFFSET[range]);
  const f = parseBookingFilter({
    ...params,
    ...dates,
    dateType: first(params.dateType) ?? "check_in",
  });
  return { f: f.q ? { ...f, from: null, to: null } : f, range };
}

/** The address of a list page that keeps the chosen range. */
export function rangedHref(
  f: BookingFilter,
  range: ListRange,
  over: Partial<BookingFilter> = {},
): string {
  const [path, query = ""] = listHref(f, over).split("?");
  const q = new URLSearchParams(query);
  q.set("range", range);
  // always written: left out, the list would fall back to the check-in date
  q.set("dateType", over.dateType ?? f.dateType);
  if (range !== "custom") {
    q.delete("from");
    q.delete("to");
  }
  return `${path}?${q.toString()}`;
}
