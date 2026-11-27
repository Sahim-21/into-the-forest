import type { Metadata } from "next";
import { OldRecordsView } from "@/components/app/records/old-records-view";
import { requireUser } from "@/lib/auth/session";
import { loadRecords } from "@/lib/records/data";
import { parseRecordFilter } from "@/lib/records/filters";

export const metadata: Metadata = { title: "Old Records" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Old Records (PRD FR-CAL-4, FR-CAL-5): bookings, payments and refunds of any date, with their files and PDFs. */
export default async function OldRecordsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const f = parseRecordFilter(await searchParams);
  const list = await loadRecords(f);
  return (
    <OldRecordsView
      f={f}
      list={list}
    />
  );
}
