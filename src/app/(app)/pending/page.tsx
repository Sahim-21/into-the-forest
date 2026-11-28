import type { Metadata } from "next";
import { PendingView } from "@/components/app/bookings/pending-view";
import { requireUser } from "@/lib/auth/session";
import { loadBookingList } from "@/lib/bookings/data";
import { parseBookingFilter } from "@/lib/bookings/list";

export const metadata: Metadata = { title: "Pending" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function PendingPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const { page } = await searchParams;
  // the bookings list with the "Has Pending" filter on
  const f = parseBookingFilter({ pending: "1", page });
  return <PendingView page={f.page} list={await loadBookingList(f)} />;
}
