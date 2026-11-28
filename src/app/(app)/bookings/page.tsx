import type { Metadata } from "next";
import { BookingListView } from "@/components/app/bookings/booking-list-view";
import { requireUser } from "@/lib/auth/session";
import { loadBookingList } from "@/lib/bookings/data";
import { parseListFilter } from "@/lib/bookings/range";
import { todayIst } from "@/lib/dates";

export const metadata: Metadata = { title: "Bookings" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function BookingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const { f, range } = parseListFilter(await searchParams, todayIst());
  const list = await loadBookingList(f);
  return <BookingListView f={f} range={range} list={list} />;
}
