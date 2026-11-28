import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { BookingStatusBadge } from "@/components/app/booking-status";
import { DateText } from "@/components/app/date-text";
import { Money } from "@/components/app/money";
import { EmptyState, ErrorState } from "@/components/app/states";
import type { BookingRow, Loaded } from "@/lib/bookings/data";
import { pageCount } from "@/lib/bookings/list";
import { cn } from "@/lib/utils";

const pageHref = (page: number) =>
  page > 1 ? `/pending?page=${page}` : "/pending";
const payHref = (id: string) => `/payments/new?booking=${id}`;
const outline = cn(buttonVariants({ variant: "outline" }), "min-h-11");

/** What has been recorded against a booking: what is due less what is still pending. */
const received = (r: BookingRow) => Math.max(r.dueP - r.pendingP, 0);

/**
 * Bookings that still have a balance. A booking leaves this list when its balance reaches zero. A cancelled booking
 * stays here while its cancellation charge is not fully paid. Opening a booking is where it is cancelled.
 */
export function PendingView({
  page,
  list,
}: {
  page: number;
  list: Loaded<{ rows: BookingRow[]; total: number }>;
}) {
  return (
    <main className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
      <div>
        <h1 className="text-2xl font-semibold">Pending</h1>
        <p className="text-muted-foreground">
          Bookings with a balance still to be paid. Open a booking to cancel it.
        </p>
      </div>
      {!list.ok ? (
        <ErrorState
          title="The pending bookings could not be loaded"
          retryHref={pageHref(page)}
        />
      ) : list.data.rows.length === 0 ? (
        <EmptyState title="Nothing is pending">
          Every booking is paid in full.
        </EmptyState>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="count">
            {list.data.total} {list.data.total === 1 ? "booking" : "bookings"}
          </p>
          <div
            className="hidden overflow-x-auto md:block"
            data-testid="pending-table"
          >
            <table className="w-full text-right text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  {["Booking ID", "Guest", "Mobile", "Check-in"].map((h) => (
                    <th key={h} scope="col" className="text-left font-medium">
                      {h}
                    </th>
                  ))}
                  {["Total", "Paid", "Balance"].map((h) => (
                    <th key={h} scope="col" className="font-medium">
                      {h}
                    </th>
                  ))}
                  <th scope="col" className="text-left font-medium">
                    Status
                  </th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.rows.map((r) => (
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
                    <td className="text-left">{r.guestMobile}</td>
                    <td className="text-left">
                      <DateText value={r.checkInAt} />
                    </td>
                    <td>
                      <Money paise={r.dueP} />
                    </td>
                    <td>
                      <Money paise={received(r)} />
                    </td>
                    <td>
                      <Money
                        paise={r.pendingP}
                        tone="pending"
                        className="font-semibold"
                      />
                    </td>
                    <td className="text-left">
                      <BookingStatusBadge status={r.status} />
                    </td>
                    <td>
                      <Link href={payHref(r.id)} className={outline}>
                        Add payment
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="grid gap-3 md:hidden" data-testid="pending-cards">
            {list.data.rows.map((r) => (
              <li key={r.id} className="grid gap-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/bookings/${r.id}`}
                    className="font-semibold underline underline-offset-4"
                  >
                    {r.code}
                  </Link>
                  <BookingStatusBadge status={r.status} />
                </div>
                <p className="text-sm">
                  {r.guestName} · {r.guestMobile}
                </p>
                <p className="text-sm text-muted-foreground">
                  Check-in <DateText value={r.checkInAt} />
                </p>
                <dl className="grid grid-cols-2 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Total</dt>
                  <dd className="text-right">
                    <Money paise={r.dueP} />
                  </dd>
                  <dt className="text-muted-foreground">Paid</dt>
                  <dd className="text-right">
                    <Money paise={received(r)} />
                  </dd>
                  <dt className="font-medium">Balance</dt>
                  <dd className="text-right font-semibold">
                    <Money paise={r.pendingP} tone="pending" />
                  </dd>
                </dl>
                <Link href={payHref(r.id)} className={outline}>
                  Add payment
                </Link>
              </li>
            ))}
          </ul>
          {pageCount(list.data.total) > 1 ? (
            <nav
              aria-label="Pages"
              className="flex items-center justify-between gap-3"
            >
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className={outline}>
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <span className="text-sm text-muted-foreground">
                Page {page} of {pageCount(list.data.total)}
              </span>
              {page < pageCount(list.data.total) ? (
                <Link href={pageHref(page + 1)} className={outline}>
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </>
      )}
    </main>
  );
}
