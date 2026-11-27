import type { Metadata } from "next";
import { CalendarMonthView } from "@/components/app/calendar/month-view";
import { requireUser } from "@/lib/auth/session";
import { loadMonth } from "@/lib/calendar/data";
import { parseMonth, parseResort } from "@/lib/calendar/model";
import { todayIst } from "@/lib/dates";

export const metadata: Metadata = { title: "Calendar" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The month calendar (PRD FR-CAL-1): check-ins, check-outs, guests staying, money due and collected, any month. */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const sp = await searchParams;
  const today = todayIst();
  const month = parseMonth(sp.month, today);
  const resort = parseResort(sp.resort);
  const days = await loadMonth(month.ref, resort.resort);
  return (
    <CalendarMonthView
      month={month.ref}
      resort={resort.resort}
      today={today}
      problem={month.problem ?? resort.problem}
      days={days}
    />
  );
}
