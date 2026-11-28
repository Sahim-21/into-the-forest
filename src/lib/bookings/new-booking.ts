/**
 * The sums behind the one-view Add Booking screen, as plain functions so they can be tested.
 * Money is whole paise. The database still works out and checks every amount when the booking is saved.
 *
 * A tariff is the price for one person for one day. A stay is charged for the number of days between check-in and
 * check-out (5th to 7th = 2 days); coming and leaving on the same date counts as 1 day. The screen asks for no times:
 * the usual ones are filled in.
 *
 * The screen asks for an advance and shows the balance. They are saved as the booking's two payment plan rows
 * ("Advance" and "Balance"); a row that would be zero is left out.
 */
import {
  DEFAULT_CHECK_IN_TIME,
  DEFAULT_CHECK_OUT_TIME,
  buildPayload,
  nightsOf,
  paiseText,
  rupees,
  validateBooking,
  type BookingFormValues,
  type BookingPayload,
  type FormErrors,
  type PlanRowInput,
  type PricingMethod,
} from "@/lib/bookings/form";
import { multiplyPaise } from "@/lib/money";

export interface TariffLine {
  /** rupees per person, as typed */
  tariff: string;
  stayTypeId: string;
  pax: string;
}

export const emptyLine = (): TariffLine => ({
  tariff: "",
  stayTypeId: "",
  pax: "",
});

export interface Stay {
  days: number;
  pricingMethod: PricingMethod;
  checkInTime: string;
  checkOutTime: string;
}

/** How a stay is charged, from its two dates. Null until both are there and in the right order. */
export function stayFor(
  checkInDate: string,
  checkOutDate: string,
): Stay | null {
  const nights = nightsOf(checkInDate, checkOutDate);
  if (nights === null || nights < 0) return null;
  // same date: one day, with times that keep check-out after check-in
  if (nights === 0)
    return {
      days: 1,
      pricingMethod: "per_person_per_stay",
      checkInTime: "09:00",
      checkOutTime: "18:00",
    };
  return {
    days: nights,
    pricingMethod: "per_person_per_night",
    checkInTime: DEFAULT_CHECK_IN_TIME,
    checkOutTime: DEFAULT_CHECK_OUT_TIME,
  };
}

type StayValues = Pick<
  BookingFormValues,
  | "checkInDate"
  | "checkOutDate"
  | "checkInTime"
  | "checkOutTime"
  | "pricingMethod"
>;

/**
 * Edit Booking has no time fields either. When the dates of a saved booking change, this keeps its stored times
 * valid, and keeps a booking that was charged by the day charged by the day. An older booking with one flat price for
 * several days stays flat. Unchanged dates leave everything exactly as it was saved.
 */
export function timesForDates(
  saved: StayValues,
  checkInDate: string,
  checkOutDate: string,
): Pick<StayValues, "checkInTime" | "checkOutTime" | "pricingMethod"> {
  const keep = {
    checkInTime: saved.checkInTime,
    checkOutTime: saved.checkOutTime,
    pricingMethod: saved.pricingMethod,
  };
  const stay = stayFor(checkInDate, checkOutDate);
  if (
    !stay ||
    (checkInDate === saved.checkInDate && checkOutDate === saved.checkOutDate)
  )
    return keep;
  const wasSameDay = saved.checkInDate === saved.checkOutDate;
  const sameDay = checkInDate === checkOutDate;
  const newTimes = sameDay
    ? saved.checkOutTime <= saved.checkInTime
    : wasSameDay;
  const byTheDay = saved.pricingMethod === "per_person_per_night" || wasSameDay;
  return {
    checkInTime: newTimes ? stay.checkInTime : saved.checkInTime,
    checkOutTime: newTimes ? stay.checkOutTime : saved.checkOutTime,
    pricingMethod: byTheDay ? stay.pricingMethod : saved.pricingMethod,
  };
}

/**
 * The screens no longer ask who brought a booking, but the database still stores it. New bookings get the switched-on
 * choice that needs no name ("Direct" when there is one). Empty when there is none.
 */
export function defaultSourceId(
  categories: readonly {
    id: number;
    name: string;
    nameMode: string;
    active: boolean;
  }[],
): string {
  const usable = categories.filter((c) => c.active && c.nameMode === "none");
  const pick = usable.find((c) => c.name === "Direct") ?? usable[0];
  return pick ? String(pick.id) : "";
}

/** Tariff x people x days for one line, or null while it is incomplete or cannot be read. */
export function lineTotal(
  line: TariffLine,
  days: number | null,
): number | null {
  if (days === null) return null;
  if (line.tariff.trim() === "" || !/^\d+$/.test(line.pax.trim())) return null;
  const pax = Number(line.pax);
  if (pax < 1 || pax > 1000) return null;
  const tariff = rupees(line.tariff, null);
  if ("error" in tariff || tariff.paise < 0) return null;
  try {
    return multiplyPaise(tariff.paise, pax, days);
  } catch {
    return null;
  }
}

export interface Totals {
  /** null while a tariff line is incomplete or a typed amount cannot be read */
  totalPaise: number | null;
  advancePaise: number | null;
  /** total - advance; null while either is unknown or the advance is too large */
  balancePaise: number | null;
  /** a plain sentence when the advance cannot work, otherwise null */
  advanceProblem: string | null;
}

export function bookingTotals(
  lines: readonly TariffLine[],
  days: number | null,
  money: Pick<
    BookingFormValues,
    "extra" | "discount" | "changeFinal" | "finalOverride"
  >,
  advance: string,
): Totals {
  const amount = (text: string): number | null => {
    const r = rupees(text);
    return "error" in r || r.paise < 0 ? null : r.paise;
  };
  const sums = lines.map((line) => lineTotal(line, days));
  const extra = amount(money.extra);
  const discount = amount(money.discount);
  let total: number | null = null;
  if (sums.every((s) => s !== null) && extra !== null && discount !== null) {
    total = sums.reduce<number>((a, b) => a + b!, 0) + extra - discount;
    if (money.changeFinal && money.finalOverride.trim() !== "")
      total = amount(money.finalOverride);
    if (total !== null && total < 0) total = null;
  }
  const advancePaise = amount(advance);
  let advanceProblem: string | null = null;
  if (advancePaise === null)
    advanceProblem = "Please enter a valid advance amount.";
  else if (total !== null && advancePaise > total)
    advanceProblem = "The advance cannot be more than the total.";
  return {
    totalPaise: total,
    advancePaise,
    balancePaise:
      total === null || advancePaise === null || advancePaise > total
        ? null
        : total - advancePaise,
    advanceProblem,
  };
}

/** The payment plan for an advance and a balance. Zero rows are left out. */
export function planFromAdvance(
  advancePaise: number,
  balancePaise: number,
  bookingDate: string,
  checkInDate: string,
): PlanRowInput[] {
  const rows: PlanRowInput[] = [];
  if (advancePaise > 0)
    rows.push({
      label: "Advance",
      dueDate: bookingDate,
      amount: paiseText(advancePaise),
    });
  if (balancePaise > 0)
    rows.push({
      label: "Balance",
      dueDate: checkInDate,
      amount: paiseText(balancePaise),
    });
  return rows;
}

export type LinesBooking =
  { ok: true; booking: BookingPayload } | { ok: false; errors: FormErrors };

/**
 * A booking with two or more tariffs: the checks, and what the database function create_booking_lines wants.
 * Extra charges, discount, a changed total and the payment plan apply to the total of the lines, so the usual booking
 * checks are run on that total.
 */
export function linesBooking(
  values: BookingFormValues,
  lines: readonly TariffLine[],
): LinesBooking {
  const days = stayFor(values.checkInDate, values.checkOutDate)?.days ?? null;
  const totals = lines.map((line) => lineTotal(line, days));
  const people = lines.reduce((n, line) => n + (Number(line.pax) || 0), 0);
  const incomplete = lines.some(
    (line, i) =>
      !line.stayTypeId ||
      line.tariff.trim() === "" ||
      line.pax.trim() === "" ||
      (days !== null && totals[i] === null),
  );
  const sum = totals.reduce<number>((a, b) => a + (b ?? 0), 0);
  // the usual checks, on one line that is worth the whole total
  const whole: BookingFormValues = {
    ...values,
    stayTypeId: lines[0]?.stayTypeId ?? "",
    pax: "1",
    tariff: paiseText(sum),
    pricingMethod: "per_person_per_stay",
  };
  const errors = validateBooking(whole, { mode: "create" });
  if (incomplete)
    errors.lines =
      "Please complete every tariff: the tariff, the stay type and PAX.";
  else if (people > 1000)
    errors.lines = "The number of people must be between 1 and 1000.";
  // a plan or amount message only makes sense once every line is complete
  if (errors.lines || days === null) {
    delete errors.plan;
    delete errors.amount;
  }
  if (Object.keys(errors).length > 0 || days === null)
    return { ok: false, errors };
  const { payload, plan } = buildPayload(whole, "create");
  delete payload.pax;
  delete payload.tariff_paise;
  delete payload.stay_type_id;
  return {
    ok: true,
    booking: {
      payload: {
        ...payload,
        pricing_method: values.pricingMethod,
        tariffs: lines.map((line) => ({
          stay_type_id: Number(line.stayTypeId),
          tariff_paise: (rupees(line.tariff) as { paise: number }).paise,
          pax: Number(line.pax),
        })),
      },
      plan,
    },
  };
}
