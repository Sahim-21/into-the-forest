import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { DateText } from "@/components/app/date-text";
import { Money } from "@/components/app/money";
import { EmptyState, ErrorState } from "@/components/app/states";
import {
  GROUPS,
  GROUP_LABELS,
  OUTCOME_LABELS,
  PERIODS,
  PERIOD_LABELS,
  byPeriod,
  totalsOf,
  type CancellationFilter,
  type CancelledRow,
  type Outcome,
} from "@/lib/cancellations/model";
import type { Loaded } from "@/lib/cancellations/data";
import { formatDisplayDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

const input =
  "min-h-11 w-full rounded-lg border bg-background px-2 text-base sm:text-sm";
const outline = cn(buttonVariants({ variant: "outline" }), "min-h-11");
/** the list shows this many bookings; the totals above always count them all */
export const LIST_LIMIT = 200;

const TONE: Record<Outcome, string> = {
  refunded: "bg-refund-soft text-refund",
  to_refund: "bg-waiting-soft text-waiting",
  no_refund: "bg-adjusted-soft text-adjusted",
  unpaid: "bg-rejected-soft text-rejected",
};

function OutcomeBadge({ row }: { row: CancelledRow }) {
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2.5 py-1 text-sm font-medium whitespace-nowrap",
        TONE[row.outcome],
      )}
    >
      {OUTCOME_LABELS[row.outcome]}
    </span>
  );
}

const payRefund = (r: CancelledRow) =>
  `/refunds/new?booking=${r.id}&amount=${(r.toRefundPaise / 100).toFixed(2)}`;

function Stat({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-xl border p-4">
      <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{children}</p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </section>
  );
}

function Filters({ f }: { f: CancellationFilter }) {
  return (
    <form
      action="/refunds"
      method="get"
      className="range-bar flex flex-wrap items-end gap-3 rounded-xl border p-3"
      aria-label="Choose cancellations"
    >
      <div className="grid w-40 gap-1">
        <label htmlFor="period" className="text-sm font-medium">
          Cancelled
        </label>
        <select
          id="period"
          name="period"
          defaultValue={f.period}
          className={input}
        >
          {PERIODS.map((p) => (
            <option key={p} value={p}>
              {PERIOD_LABELS[p]}
            </option>
          ))}
        </select>
      </div>
      <div className="range-custom flex flex-wrap items-end gap-3">
        {(["from", "to"] as const).map((name) => (
          <div key={name} className="grid gap-1">
            <label htmlFor={name} className="text-sm font-medium">
              {name === "from" ? "From" : "To"}
            </label>
            <input
              id={name}
              name={name}
              type="date"
              defaultValue={f[name] ?? ""}
              className={input}
            />
          </div>
        ))}
      </div>
      <div className="grid w-40 gap-1">
        <label htmlFor="group" className="text-sm font-medium">
          Count by
        </label>
        <select
          id="group"
          name="group"
          defaultValue={f.group}
          className={input}
        >
          {GROUPS.map((g) => (
            <option key={g} value={g}>
              {GROUP_LABELS[g]}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
      >
        Apply
      </button>
    </form>
  );
}

function periodWords(f: CancellationFilter): string {
  if (!f.from && !f.to) return "all dates";
  if (f.from && f.to)
    return `${formatDisplayDate(f.from)} to ${formatDisplayDate(f.to)}`;
  return f.from
    ? `from ${formatDisplayDate(f.from)}`
    : `up to ${formatDisplayDate(f.to!)}`;
}

/** Cancellations and refunds: totals, counts by week / month / year, and every cancelled booking. */
export function CancellationsView({
  f,
  list,
}: {
  f: CancellationFilter;
  list: Loaded<CancelledRow[]>;
}) {
  const rows = list.ok ? list.data : [];
  const t = totalsOf(rows);
  const periods = byPeriod(rows, f.group);
  const shown = rows.slice(0, LIST_LIMIT);
  return (
    <main className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Cancellations & Refunds</h1>
        <Link href="/refunds/records" className={outline}>
          Refund records
        </Link>
      </div>
      {f.problem ? (
        <p
          role="status"
          className="rounded-lg border border-waiting/40 bg-waiting-soft p-3 text-sm"
        >
          {f.problem}
        </p>
      ) : null}
      <Filters f={f} />
      {!list.ok ? (
        <ErrorState
          title="The cancellations could not be loaded"
          retryHref="/refunds"
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No cancellations in these dates"
          action={
            <Link href="/refunds?period=all" className={outline}>
              Show all dates
            </Link>
          }
        >
          Nothing was cancelled: {periodWords(f)}.
        </EmptyState>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="period">
            Cancelled {periodWords(f)}
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              title="Cancellations"
              hint={`${t.withRefund} with refund · ${t.noRefund} no refund`}
            >
              {t.cancellations}
            </Stat>
            <Stat title="Booking value cancelled" hint="Removed from revenue">
              <Money paise={t.bookingPaise} />
            </Stat>
            <Stat
              title="Refunded"
              hint={
                t.toRefundPaise > 0
                  ? `${formatPaise(t.toRefundPaise)} still to be paid`
                  : "Nothing waiting to be paid"
              }
            >
              <Money paise={t.refundedPaise} tone="refund" />
            </Stat>
            <Stat
              title="Resort kept"
              hint={`of ${formatPaise(t.receivedPaise)} received`}
            >
              <Money paise={t.keptPaise} tone="approved" />
            </Stat>
          </div>

          <section className="grid gap-2" aria-label="Counts by period">
            <h2 className="text-lg font-semibold">
              By {GROUP_LABELS[f.group].toLowerCase()}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th scope="col" className="text-left font-medium">
                      {GROUP_LABELS[f.group]}
                    </th>
                    {[
                      "Cancellations",
                      "With refund",
                      "No refund",
                      "Refunded",
                      "Kept",
                    ].map((h) => (
                      <th key={h} scope="col" className="font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {periods.map((p) => (
                    <tr key={p.start} className="border-b">
                      <th scope="row" className="text-left font-medium">
                        {p.label}
                      </th>
                      <td className="tabular-nums">{p.cancellations}</td>
                      <td className="tabular-nums">{p.withRefund}</td>
                      <td className="tabular-nums">{p.noRefund}</td>
                      <td>
                        <Money paise={p.refundedPaise} tone="refund" />
                      </td>
                      <td>
                        <Money paise={p.keptPaise} tone="approved" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="grid gap-2" aria-label="Cancelled bookings">
            <h2 className="text-lg font-semibold">Cancelled bookings</h2>
            {rows.length > shown.length ? (
              <p className="text-sm text-muted-foreground">
                Showing the latest {shown.length} of {rows.length}. The totals
                above count all of them.
              </p>
            ) : null}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-right text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    {["Booking ID", "Guest", "Cancelled on"].map((h) => (
                      <th key={h} scope="col" className="text-left font-medium">
                        {h}
                      </th>
                    ))}
                    {["Booking", "Received", "Refunded", "Kept"].map((h) => (
                      <th key={h} scope="col" className="font-medium">
                        {h}
                      </th>
                    ))}
                    <th scope="col" className="text-left font-medium">
                      Refund
                    </th>
                    <th scope="col" className="text-left font-medium">
                      Reason
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className="border-b">
                      <th scope="row" className="text-left font-medium">
                        <Link
                          href={`/bookings/${r.id}`}
                          className="underline underline-offset-4"
                        >
                          {r.code}
                        </Link>
                      </th>
                      <td className="text-left">{r.guestName}</td>
                      <td className="text-left">
                        <DateText value={r.cancelledOn} />
                        {r.status === "no_show" ? " (no-show)" : ""}
                      </td>
                      <td>
                        <Money paise={r.bookingPaise} />
                      </td>
                      <td>
                        <Money paise={r.receivedPaise} />
                      </td>
                      <td>
                        <Money paise={r.refundedPaise} tone="refund" />
                      </td>
                      <td>
                        <Money paise={r.keptPaise} tone="approved" />
                      </td>
                      <td className="text-left">
                        <OutcomeBadge row={r} />
                        {r.toRefundPaise > 0 ? (
                          <Link
                            href={payRefund(r)}
                            className="mt-1 block underline underline-offset-4"
                          >
                            Pay <Money paise={r.toRefundPaise} />
                          </Link>
                        ) : null}
                      </td>
                      <td className="text-left">{r.reason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="grid gap-3 lg:hidden">
              {shown.map((r) => (
                <li key={r.id} className="grid gap-2 rounded-xl border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link
                      href={`/bookings/${r.id}`}
                      className="font-semibold underline underline-offset-4"
                    >
                      {r.code}
                    </Link>
                    <OutcomeBadge row={r} />
                  </div>
                  <p className="text-sm">
                    {r.guestName} ·{" "}
                    {r.status === "no_show" ? "No-show" : "Cancelled"}{" "}
                    <DateText value={r.cancelledOn} />
                  </p>
                  <dl className="grid grid-cols-2 gap-y-1 text-sm">
                    {(
                      [
                        ["Booking", r.bookingPaise],
                        ["Received", r.receivedPaise],
                        ["Refunded", r.refundedPaise],
                        ["Kept", r.keptPaise],
                      ] as const
                    ).map(([label, paise]) => (
                      <div
                        key={label}
                        className="col-span-2 flex justify-between"
                      >
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd>
                          <Money paise={paise} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {r.reason ? <p className="text-sm">{r.reason}</p> : null}
                  {r.toRefundPaise > 0 ? (
                    <Link href={payRefund(r)} className={outline}>
                      Pay refund
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
