import type { Metadata } from "next";
import { CancellationsView } from "@/components/app/cancellations/cancellations-view";
import { requireUser } from "@/lib/auth/session";
import { loadCancellations } from "@/lib/cancellations/data";
import { parseCancellationFilter } from "@/lib/cancellations/model";
import { todayIst } from "@/lib/dates";

export const metadata: Metadata = { title: "Cancellations & Refunds" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Page({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const f = parseCancellationFilter(await searchParams, todayIst());
  return (
    <CancellationsView f={f} list={await loadCancellations(f.from, f.to)} />
  );
}
