import type { ReactNode } from "react";
import Link from "next/link";
import { formatPaise } from "@/lib/money";
import {
  AlertTriangle,
  BadgeCheck,
  Ban,
  IndianRupee,
  Undo2,
  BookOpen,
  CalendarClock,
  Clock,
  Info,
  LogIn,
  LogOut,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { Money, type MoneyTone } from "@/components/app/money";
import { StatusBadge, SelfApprovedTag } from "@/components/app/status-badge";
import { DateText } from "@/components/app/date-text";
import { EmptyState, ErrorState } from "@/components/app/states";
import { cn } from "@/lib/utils";
import {
  RANGE_KEYS,
  RANGE_LABELS,
  dashboardHref,
  periodText,
  type DashboardFilter,
} from "@/lib/dashboard/filters";
import {
  buildAlerts,
  describeActivity,
  type ActivityRow,
  type Alerts,
  type ResortRow,
  type Summary,
} from "@/lib/dashboard/model";
import type { Part, RecentBooking, RecentMoney } from "@/lib/dashboard/data";
import type { Totals } from "@/lib/cancellations/model";

const failed = (href: string, what: string) => (
  <ErrorState title={`${what} could not be loaded`} retryHref={href} />
);

function Card({
  icon: Icon,
  title,
  info,
  hint,
  children,
  className,
}: {
  icon: LucideIcon;
  title: string;
  info: string;
  hint: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn("rounded-xl border bg-card p-4", className)}
    >
      <div className="flex items-center justify-between gap-2">
        <Icon
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <h2 className="mr-auto text-sm font-medium text-muted-foreground">
          {title}
        </h2>
        <details className="relative">
          <summary
            className="-m-3 flex size-11 cursor-pointer list-none items-center justify-center text-muted-foreground"
            aria-label={`About ${title}`}
          >
            <Info className="size-4" aria-hidden="true" />
          </summary>
          <p className="absolute right-0 z-10 mt-2 w-64 rounded-lg border bg-popover p-3 text-sm shadow-md">
            {info}
          </p>
        </details>
      </div>
      <div className="mt-3 text-3xl font-semibold tracking-tight">
        {children}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </section>
  );
}

function Count({ n }: { n: number }) {
  return <span className="tabular-nums">{n.toLocaleString("en-IN")}</span>;
}

/** The numbers at the top. Exactly one card is "Total Collection"; Waiting is its own card (FR-DSH-2). */
export function StatCards({ s, period }: { s: Summary; period: string }) {
  return (
    <div
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="stat-cards"
    >
      <Card
        icon={BookOpen}
        title="Total Bookings"
        className="col-span-2 sm:col-span-1"
        info="Bookings made in the chosen period, including ones later cancelled."
        hint={`Booked ${period}`}
      >
        <Count n={s.totalBookings} />
      </Card>
      <Card
        icon={LogIn}
        title="Today's Check-ins"
        info="Guests arriving today. Cancelled and no-show bookings are not counted."
        hint="Today"
      >
        <Count n={s.checkinsToday} />
      </Card>
      <Card
        icon={LogOut}
        title="Today's Check-outs"
        info="Guests leaving today. Cancelled and no-show bookings are not counted."
        hint="Today"
      >
        <Count n={s.checkoutsToday} />
      </Card>
      <Card
        icon={CalendarClock}
        title="Expected Collection"
        className="col-span-2 sm:col-span-1"
        info="Money the payment plans say should arrive in the chosen period."
        hint={`Due ${period}`}
      >
        <Money paise={s.expectedPaise} tone="pending" />
      </Card>
      <Card
        icon={BadgeCheck}
        title="Total Collection"
        info="Payments received in the chosen period, by payment date, with refunds taken off."
        hint={`Paid ${period}`}
        className="col-span-2 border-approved/40 sm:col-span-1"
      >
        <Money paise={s.totalCollectionPaise} tone="approved" />
        <p className="mt-1 text-sm font-normal">
          Refunds <Money paise={s.refundsPaise} tone="refund" /> · Net
          Collection <Money paise={s.netCollectionPaise} />
        </p>
      </Card>
      {/* only older records can still be waiting */}
      {s.waitingPaise > 0 || s.waitingItems > 0 ? (
        <Card
          icon={Clock}
          title="Not counted yet"
          info="Older payments from the chosen period that are not part of the Total Collection."
          hint={`Entered ${period}. ${s.waitingItems} ${s.waitingItems === 1 ? "item is" : "items are"} not counted in all`}
          className="col-span-2 border-waiting/40 sm:col-span-1"
        >
          <Money paise={s.waitingPaise} tone="waiting" />
        </Card>
      ) : null}
      <Card
        icon={Wallet}
        title="Pending Amount"
        className="col-span-2 sm:col-span-1"
        info="The amount due less payments received, plus refunds."
        hint="As of today"
      >
        <Money paise={s.pendingPaise} tone="pending" />
      </Card>
    </div>
  );
}

/** Period buttons and custom dates. A plain form (works without scripts). */
export function PeriodForm({ f }: { f: DashboardFilter }) {
  return (
    <form
      action="/dashboard"
      method="get"
      className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3"
      aria-label="Choose period"
    >
      <div className="grid gap-1">
        <label htmlFor="range" className="text-sm font-medium">
          Period
        </label>
        <select
          id="range"
          name="range"
          defaultValue={f.range}
          className="h-11 rounded-lg border bg-background px-2 text-base sm:text-sm"
        >
          {RANGE_KEYS.map((k) => (
            <option key={k} value={k}>
              {RANGE_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <label htmlFor="from" className="text-sm font-medium">
          From (custom)
        </label>
        <input
          id="from"
          name="from"
          type="date"
          defaultValue={f.range === "custom" ? f.from : undefined}
          className="h-11 rounded-lg border bg-background px-2 text-base sm:text-sm"
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor="to" className="text-sm font-medium">
          To (custom)
        </label>
        <input
          id="to"
          name="to"
          type="date"
          defaultValue={f.range === "custom" ? f.to : undefined}
          className="h-11 rounded-lg border bg-background px-2 text-base sm:text-sm"
        />
      </div>
      <button
        type="submit"
        className="h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
      >
        Show
      </button>
    </form>
  );
}

export function AlertsPanel({
  alerts,
  period,
}: {
  alerts: Alerts;
  period: string;
}) {
  const items = buildAlerts(alerts, period);
  if (items.length === 0)
    return (
      <p className="rounded-lg border p-3 text-sm" role="status">
        Nothing needs your attention right now.
      </p>
    );
  return (
    <ul className="grid gap-2" aria-label="Alerts">
      {items.map((a) => (
        <li
          key={a.key}
          className={cn(
            "flex items-start gap-2 rounded-lg border p-3 text-sm",
            a.tone === "danger" && "border-rejected/40 bg-rejected-soft",
            a.tone === "warning" && "border-waiting/40 bg-waiting-soft",
          )}
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {a.text}
        </li>
      ))}
    </ul>
  );
}

const money: [keyof ResortRow, string, MoneyTone][] = [
  ["expectedPaise", "Expected", "pending"],
  ["totalCollectionPaise", "Total Collection", "approved"],
  ["refundsPaise", "Refunds", "refund"],
  ["netCollectionPaise", "Net", "neutral"],
  ["pendingPaise", "Pending", "pending"],
];

/** A table from tablet width up; one card per resort on a phone (UI spec section 5). */
export function ResortTable({ rows }: { rows: ResortRow[] }) {
  if (rows.length === 0)
    return (
      <EmptyState title="No resorts yet">
        Add a resort under Resorts and it will appear here.
      </EmptyState>
    );
  return (
    <>
      <div
        className="hidden overflow-x-auto sm:block"
        data-testid="resort-table"
      >
        <table className="w-full text-right">
          <thead>
            <tr className="border-b text-sm text-muted-foreground">
              <th scope="col" className="py-2 text-left font-medium">
                Resort
              </th>
              <th scope="col" className="font-medium">
                Bookings
              </th>
              {money.map(([, l]) => (
                <th key={l} scope="col" className="px-2 font-medium">
                  {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.resortId} className="border-b">
                <th scope="row" className="py-2 text-left font-medium">
                  {r.name}{" "}
                  {!r.isActive ? (
                    <span className="text-xs text-muted-foreground">
                      (closed)
                    </span>
                  ) : null}
                </th>
                <td className="tabular-nums">{r.bookings}</td>
                {money.map(([k, l, tone]) => (
                  <td key={l} className="px-2">
                    <Money paise={r[k] as number} tone={tone} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="grid gap-3 sm:hidden" data-testid="resort-cards">
        {rows.map((r) => (
          <li key={r.resortId} className="rounded-xl border p-3">
            <p className="font-medium">
              {r.name}{" "}
              {!r.isActive ? (
                <span className="text-xs text-muted-foreground">(closed)</span>
              ) : null}
            </p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Bookings</dt>
              <dd className="text-right tabular-nums">{r.bookings}</dd>
              {money.map(([k, l, tone]) => (
                <div key={l} className="col-span-2 flex justify-between">
                  <dt className="text-muted-foreground">{l}</dt>
                  <dd>
                    <Money paise={r[k] as number} tone={tone} />
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

export function RecentBookings({ rows }: { rows: RecentBooking[] }) {
  if (rows.length === 0)
    return (
      <EmptyState title="No bookings yet">
        Bookings will appear here once they are added.
      </EmptyState>
    );
  return (
    <ul className="grid gap-2">
      {rows.map((b) => (
        <li
          key={b.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
        >
          <span>
            <span className="font-medium">{b.guest}</span> ·{" "}
            <Link
              href={"/bookings/" + b.id}
              className="underline underline-offset-4"
            >
              {b.code}
            </Link>{" "}
          </span>
          <span className="flex items-center gap-2">
            <DateText value={b.checkIn} />
            {b.finalPaise !== null ? <Money paise={b.finalPaise} /> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function RecentPayments({ rows }: { rows: RecentMoney[] }) {
  if (rows.length === 0)
    return (
      <EmptyState title="No payments yet">
        Payments and refunds will appear here once they are recorded.
      </EmptyState>
    );
  return (
    <ul className="grid gap-2">
      {rows.map((p) => (
        <li
          key={p.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
        >
          <span>
            {p.kind === "refund" ? "Refund" : "Payment"}{" "}
            <Link
              href={(p.kind === "refund" ? "/refunds/" : "/payments/") + p.id}
              className="underline underline-offset-4"
            >
              {p.code}
            </Link>{" "}
            · <DateText value={p.date} />
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <Money
              paise={p.amountPaise}
              tone={
                p.kind === "refund"
                  ? "refund"
                  : p.status === "reversed"
                    ? "reversed"
                    : "neutral"
              }
            />
            <StatusBadge status={p.status} />
            {p.selfApproved ? <SelfApprovedTag /> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function RecentActivity({
  rows,
}: {
  rows: (ActivityRow & { at: string })[];
}) {
  const lines = rows
    .map((r) => ({ at: r.at, id: r.id, text: describeActivity(r) }))
    .filter(
      (x): x is { at: string; id: number; text: string } => x.text !== null,
    )
    .slice(0, 8);
  if (lines.length === 0)
    return (
      <EmptyState title="No activity yet">
        What people do will be listed here.
      </EmptyState>
    );
  return (
    <ul className="grid gap-2">
      {lines.map((l) => (
        <li key={l.id} className="rounded-lg border p-3 text-sm">
          {l.text}{" "}
          <span className="text-muted-foreground">
            · <DateText value={l.at} withTime />
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface DashboardData {
  filter: DashboardFilter;
  summary: Part<Summary>;
  alerts: Part<Alerts>;
  bookings: Part<RecentBooking[]>;
  money: Part<RecentMoney[]>;
  activity: Part<(ActivityRow & { at: string })[]>;
  /** revenue of the bookings made in the period, and what was cancelled in it */
  revenue?: Part<{ revenuePaise: number; bookings: number }>;
  cancelled?: Part<Totals>;
  /** the chart (a client component) and anything shown beside the alerts */
  chart: ReactNode;
  notices?: ReactNode;
}

/** What the bookings are worth, and what cancellations took away and left behind. */
export function RevenueCards({
  revenue,
  cancelled,
  period,
}: {
  revenue: { revenuePaise: number; bookings: number };
  cancelled: Totals;
  period: string;
}) {
  return (
    <div
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="revenue-cards"
    >
      <Card
        icon={IndianRupee}
        className="col-span-2 sm:col-span-1"
        title="Revenue"
        info="Bookings made in the chosen period at their full amount. A cancelled booking counts only for what the resort keeps."
        hint={`Booked ${period}`}
      >
        <Money paise={revenue.revenuePaise} tone="approved" />
      </Card>
      <Card
        icon={Ban}
        className="col-span-2 sm:col-span-1"
        title="Cancellations"
        info="Bookings cancelled or marked no-show in the chosen period."
        hint={`${cancelled.withRefund} with refund · ${cancelled.noRefund} no refund`}
      >
        <Count n={cancelled.cancellations} />
      </Card>
      <Card
        icon={Undo2}
        className="col-span-2 sm:col-span-1"
        title="Refunded on cancellations"
        info="Refunds paid on the bookings cancelled in the chosen period."
        hint={
          cancelled.toRefundPaise > 0
            ? `${formatPaise(cancelled.toRefundPaise)} still to be paid`
            : `Cancelled ${period}`
        }
      >
        <Money paise={cancelled.refundedPaise} tone="refund" />
      </Card>
      <Card
        icon={Wallet}
        className="col-span-2 sm:col-span-1"
        title="Kept from cancellations"
        info="What the resort keeps of the money received for the bookings cancelled in the chosen period."
        hint={`Cancelled ${period}`}
      >
        <Money paise={cancelled.keptPaise} />
      </Card>
    </div>
  );
}

/** The whole page, as plain markup from loaded data, so it can be tested without a browser or database. */
export function DashboardView(d: DashboardData) {
  const f = d.filter;
  const period = periodText(f.from, f.to);
  const href = dashboardHref(f);
  const section = (title: string, body: ReactNode) => (
    <section className="grid gap-2" aria-label={title}>
      <h2 className="text-lg font-semibold">{title}</h2>
      {body}
    </section>
  );
  return (
    <main className="flex flex-1 flex-col gap-5 p-3 sm:p-4">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-muted-foreground">
          Into the Forest Resort · {RANGE_LABELS[f.range]}: {period}
        </p>
      </div>
      {f.problem ? (
        <p
          role="status"
          className="rounded-lg border border-waiting/40 bg-waiting-soft p-3 text-sm"
        >
          {f.problem}
        </p>
      ) : null}
      <PeriodForm f={f} />
      {d.notices}
      {d.summary.ok ? (
        <StatCards s={d.summary.data} period={period} />
      ) : (
        failed(href, "The numbers")
      )}
      {d.revenue && d.cancelled
        ? section(
            "Revenue and cancellations",
            d.revenue.ok && d.cancelled.ok ? (
              <RevenueCards
                revenue={d.revenue.data}
                cancelled={d.cancelled.data}
                period={period}
              />
            ) : (
              failed(href, "Revenue and cancellations")
            ),
          )
        : null}
      {section(
        "Needs attention",
        d.alerts.ok ? (
          <AlertsPanel alerts={d.alerts.data} period={period} />
        ) : (
          failed(href, "The alerts")
        ),
      )}
      {section("Collection over time", d.chart)}
      <div className="grid gap-5 lg:grid-cols-3">
        {section(
          "Recent bookings",
          d.bookings.ok ? (
            <RecentBookings rows={d.bookings.data} />
          ) : (
            failed(href, "Recent bookings")
          ),
        )}
        {section(
          "Recent payments and refunds",
          d.money.ok ? (
            <RecentPayments rows={d.money.data} />
          ) : (
            failed(href, "Recent payments")
          ),
        )}
        {section(
          "Recent activity",
          d.activity.ok ? (
            <RecentActivity rows={d.activity.data} />
          ) : (
            failed(href, "Recent activity")
          ),
        )}
      </div>
    </main>
  );
}
