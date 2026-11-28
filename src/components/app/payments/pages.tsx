import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/app/states";
import {
  MoneyForm,
  type MoneyBookingInfo,
} from "@/components/app/payments/money-form";
import {
  MoneyDetailView,
  MoneyListView,
} from "@/components/app/payments/money-views";
import { requireUser } from "@/lib/auth/session";
import { todayIst } from "@/lib/dates";
import {
  type BookingForMoney,
  loadBookingForMoney,
  loadMoneyDetail,
  loadMoneyList,
  loadPeople,
  loadProviderChoices,
} from "@/lib/payments/data";
import {
  METHODS,
  emptyMoneyForm,
  type MoneyFormValues,
} from "@/lib/payments/form";
import { parseMoneyFilter } from "@/lib/payments/list";
import type { Kind } from "@/lib/payments/rules";
import { paiseText } from "@/lib/bookings/form";
import { cn } from "@/lib/utils";

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;
const path = (kind: Kind) => (kind === "payment" ? "/payments" : "/refunds");
const word = (kind: Kind) => (kind === "payment" ? "payment" : "refund");

export async function ListPage({ kind, sp }: { kind: Kind; sp: SP }) {
  await requireUser();
  const f = parseMoneyFilter(kind, sp);
  const [list, people, providers] = await Promise.all([
    loadMoneyList(f),
    loadPeople(),
    loadProviderChoices(),
  ]);
  return (
    <MoneyListView f={f} list={list} people={people} providers={providers} />
  );
}

function bookingInfo(b: BookingForMoney): MoneyBookingInfo {
  const f = b.financials;
  const n = (x: number | null | undefined) => Number(x ?? 0);
  return {
    id: b.id,
    code: b.code,
    guestName: b.guestName,
    resortName: b.resortName,
    statusText:
      b.status === "no_show"
        ? "No-show"
        : b.status.charAt(0).toUpperCase() +
          b.status.slice(1).replace("_", "-"),
    pendingPaise: n(f?.pending_paise),
    refund: {
      approvedPaise: n(f?.total_collection_paise),
      refundsApprovedPaise: n(f?.refunds_approved_paise),
      refundDuePaise: n(f?.refund_due_paise),
      mostPaise: n(f?.refundable_limit_paise),
    },
  };
}

export async function NewPage({ kind, sp }: { kind: Kind; sp: SP }) {
  await requireUser();
  const bookingId = first(sp.booking);
  const shell = (body: React.ReactNode) => (
    <main className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
      <div>
        <Link
          href={
            kind === "refund"
              ? path(kind)
              : bookingId
                ? `/bookings/${bookingId}?tab=payments`
                : "/bookings"
          }
          className="text-sm underline underline-offset-4"
        >
          {kind === "refund"
            ? "All refunds"
            : bookingId
              ? "Back to the booking"
              : "All bookings"}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">
          {kind === "payment" ? "Add Payment" : "Add Refund"}
        </h1>
      </div>
      {body}
    </main>
  );
  if (!bookingId) {
    return shell(
      <EmptyState
        title="Choose a booking first"
        action={
          <Link href="/bookings" className={cn(buttonVariants(), "min-h-11")}>
            Open the bookings
          </Link>
        }
      >
        Open a booking and use its Add{" "}
        {kind === "payment" ? "Payment" : "Refund"} button.
      </EmptyState>,
    );
  }
  const [b, providers] = await Promise.all([
    loadBookingForMoney(bookingId),
    loadProviderChoices(),
  ]);
  if (!b.ok)
    return shell(
      <ErrorState
        title="The booking could not be loaded"
        retryHref={`${path(kind)}/new?booking=${bookingId}`}
      />,
    );
  if (!b.data) notFound();
  const initial = emptyMoneyForm(b.data.id);
  if (kind === "refund") {
    // the refund agreed on the cancel screen (anything unexpected is ignored)
    const amount = first(sp.amount) ?? "";
    if (/^\d{1,12}(\.\d{1,2})?$/.test(amount)) {
      initial.amount = amount;
      initial.reason = "Booking cancelled";
    }
  }
  if (kind === "payment") {
    // the advance and payment type chosen on Add Booking (anything unexpected is ignored)
    const amount = first(sp.amount) ?? "";
    if (/^\d{1,12}(\.\d{1,2})?$/.test(amount)) initial.amount = amount;
    const method = METHODS.find((m) => m === first(sp.method));
    if (method) initial.method = method;
  }
  return shell(
    <MoneyForm
      kind={kind}
      mode="create"
      booking={bookingInfo(b.data)}
      providers={providers}
      initial={initial}
      today={todayIst()}
    />,
  );
}

export async function DetailPage({
  kind,
  id,
  sp,
}: {
  kind: Kind;
  id: string;
  sp: SP;
}) {
  const user = await requireUser();
  const d = await loadMoneyDetail(kind, id);
  if (!d.ok)
    return (
      <main className="flex flex-1 flex-col gap-4 p-4">
        <ErrorState
          title={`The ${word(kind)} could not be loaded`}
          retryHref={`${path(kind)}/${id}`}
        />
      </main>
    );
  if (!d.data) notFound();
  const warn = (first(sp.warn) ?? "")
    .split(",")
    .filter((w) => /^[A-Z_]{3,40}$/.test(w));
  return (
    <MoneyDetailView
      d={d.data}
      me={user.id}
      saved={first(sp.saved) === "1"}
      warnings={warn}
    />
  );
}

export async function EditPage({ kind, id }: { kind: Kind; id: string }) {
  await requireUser();
  const [d, providers] = await Promise.all([
    loadMoneyDetail(kind, id),
    loadProviderChoices(),
  ]);
  if (!d.ok)
    return (
      <main className="flex flex-1 flex-col gap-4 p-4">
        <ErrorState
          title={`The ${word(kind)} could not be loaded`}
          retryHref={`${path(kind)}/${id}/edit`}
        />
      </main>
    );
  if (!d.data) notFound();
  const { item, booking, financials } = d.data;
  if (item.status !== "waiting") redirect(`${path(kind)}/${id}`);
  const n = (x: number | null | undefined) => Number(x ?? 0);
  const initial: MoneyFormValues = {
    bookingId: item.bookingId,
    amount: paiseText(item.amountP),
    method: item.method,
    providerId: d.data.providerId === null ? "" : String(d.data.providerId),
    providerOther: item.providerOther ?? "",
    date: item.date,
    time: item.time ? item.time.slice(0, 5) : "",
    reference: item.reference ?? "",
    remarks: d.data.remarks ?? "",
    reason: item.reason ?? "",
  };
  return (
    <main className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
      <div>
        <Link
          href={`${path(kind)}/${id}`}
          className="text-sm underline underline-offset-4"
        >
          Back to {item.code}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">Change {item.code}</h1>
        <p className="text-muted-foreground">
          You can change it only while it is waiting for approval. Your reason
          is kept in the history.
        </p>
      </div>
      <MoneyForm
        kind={kind}
        mode="edit"
        booking={{
          id: booking.id,
          code: booking.code,
          guestName: item.guestName,
          resortName: booking.resortName,
          statusText: booking.status,
          pendingPaise: n(financials?.pending_paise),
          refund: {
            approvedPaise: n(financials?.total_collection_paise),
            refundsApprovedPaise: n(financials?.refunds_approved_paise),
            refundDuePaise: n(financials?.refund_due_paise),
            mostPaise: n(financials?.refundable_limit_paise),
          },
        }}
        providers={providers}
        initial={initial}
        today={todayIst()}
        edit={{ id: item.id, version: item.version }}
      />
    </main>
  );
}
