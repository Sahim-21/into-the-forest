import { Suspense } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import CollectionChartLoader from "@/components/app/dashboard/collection-chart-loader";
import { DashboardView } from "@/components/app/dashboard/dashboard-view";
import { SheetSyncNotice } from "@/components/app/dashboard/sheet-sync-notice";
import { EmptyState, ErrorState } from "@/components/app/states";
import { describeOwnerEvent, type AuditRow } from "@/lib/accounts/rules";
import { loadCancellations, loadRevenue } from "@/lib/cancellations/data";
import { totalsOf } from "@/lib/cancellations/model";
import { requireUser } from "@/lib/auth/session";
import {
  loadActivity,
  loadAlerts,
  loadChart,
  loadRecentBookings,
  loadRecentMoney,
  loadSummary,
} from "@/lib/dashboard/data";
import { dashboardHref, parseDashboardFilter } from "@/lib/dashboard/filters";
import { DateText } from "@/components/app/date-text";
import Link from "next/link";
import { todayIst } from "@/lib/dates";
import { createClient } from "@/lib/supabase/server";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const user = await requireUser();
  const filter = parseDashboardFilter(await searchParams);

  const [summary, alerts, bookings, money, activity, chart, revenue, gone] =
    await Promise.all([
      loadSummary(filter),
      loadAlerts(filter),
      loadRecentBookings(filter),
      loadRecentMoney(filter),
      loadActivity(filter),
      loadChart(filter),
      loadRevenue(filter.from, filter.to),
      loadCancellations(filter.from, filter.to),
    ]);
  const cancelled = gone.ok
    ? { ok: true as const, data: totalsOf(gone.data) }
    : { ok: false as const };

  const effective = filter;
  const href = dashboardHref(effective);

  const chartNode = !chart.ok ? (
    <ErrorState title="The chart could not be loaded" retryHref={href} />
  ) : chart.data.points.every(
      (p) => p.totalCollectionPaise + p.waitingPaise + p.expectedPaise === 0,
    ) ? (
    <EmptyState title="Nothing to chart yet">
      No payments or payment plans fall in this period.
    </EmptyState>
  ) : (
    <CollectionChartLoader
      points={chart.data.points}
      grain={chart.data.grain}
    />
  );

  return (
    <DashboardView
      filter={effective}
      summary={summary}
      alerts={alerts}
      bookings={bookings}
      money={money}
      activity={activity}
      revenue={revenue}
      cancelled={cancelled}
      chart={chartNode}
      notices={
        <Suspense fallback={null}>
          <OwnerNotices isOwner={user.role === "owner"} />
          {user.role === "owner" ? <SheetSync /> : null}
          <AgentHolds />
        </Suspense>
      }
    />
  );
}

/** Sensitive actions on Owner accounts in the last 30 days, shown to every user (FR-AUTH-12, FR-AUTH-14). */
async function loadNotices() {
  const supabase = await createClient();
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const [{ data }, { data: owners }] = await Promise.all([
    supabase
      .from("audit_logs")
      .select(
        "action, actor_name, occurred_at, reason, changed_fields, old_data, new_data",
      )
      .eq("table_name", "user_profiles")
      .gte("occurred_at", since)
      .order("id", { ascending: false })
      .limit(60),
    supabase.rpc("active_owner_count"),
  ]);
  const lines = ((data ?? []) as AuditRow[])
    .map((r) => ({ at: r.occurred_at, text: describeOwnerEvent(r) }))
    .filter((x): x is { at: string; text: string } => x.text !== null)
    .slice(0, 8);
  return { lines, owners: owners as number | null };
}

/** Rooms agents hold by typing their name in the Owner spreadsheet, from today on. */
async function AgentHolds() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("room_holds")
    .select("id, day, held_by, accommodation_units(unit_label)")
    .eq("status", "active")
    .gte("day", todayIst())
    .order("day")
    .order("held_by")
    .limit(60);
  if (!data?.length) return null;
  return (
    <Alert role="status">
      <AlertTitle>Rooms held by agents</AlertTitle>
      <AlertDescription className="grid justify-items-start gap-2">
        <ul className="grid gap-1">
          {data.map((h) => (
            <li key={h.id}>
              <DateText value={h.day} />: {h.accommodation_units.unit_label},{" "}
              <strong>{h.held_by}</strong>
            </li>
          ))}
        </ul>
        <p>
          To book one, add a booking for that date, choose the room and tick
          that it is the agent&apos;s. To free one, remove the name from the
          Owner sheet.
        </p>
        <Link
          href="/bookings/new"
          className="inline-flex min-h-11 items-center font-medium underline"
        >
          Add booking
        </Link>
      </AlertDescription>
    </Alert>
  );
}

/** Bookings still to be written to the Google Sheets. Read with the Owner's own login. */
async function SheetSync() {
  const supabase = await createClient();
  const { count } = await supabase
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .neq("sheets_sync_status", "synced");
  return <SheetSyncNotice waiting={count ?? 0} />;
}

async function OwnerNotices({ isOwner }: { isOwner: boolean }) {
  const { lines, owners } = await loadNotices();
  return (
    <>
      {isOwner && owners === 1 ? (
        <Alert role="status">
          <AlertTitle>Only one Owner account exists</AlertTitle>
          <AlertDescription>
            Add a second Owner (People → Add person) so access can be recovered.
          </AlertDescription>
        </Alert>
      ) : null}
      {lines.length > 0 ? (
        <section aria-labelledby="notices" className="grid gap-2">
          <h2 id="notices" className="text-lg font-semibold">
            Owner account notices
          </h2>
          <ul className="grid gap-2">
            {lines.map((l, i) => (
              <li key={i} className="rounded border p-3 text-sm">
                {l.text}{" "}
                <span className="text-muted-foreground">
                  · <DateText value={l.at} withTime />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
