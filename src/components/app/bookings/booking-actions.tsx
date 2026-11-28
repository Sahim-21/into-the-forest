"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PlanChangeSection } from "@/components/app/bookings/plan-change";
import type { LockedRow } from "@/components/app/bookings/plan-editor";
import {
  cancelBookingAction,
  changeChargeAction,
  changePlanAction,
  setStatusAction,
} from "@/lib/bookings/actions";
import {
  buttonText,
  parseCharge,
  refundSplit,
  type CancelKind,
} from "@/lib/bookings/cancel";
import { paiseText, type PlanRowInput } from "@/lib/bookings/form";
import type { ProviderChoice } from "@/lib/payments/form";
import type { EditPlanCheck } from "@/lib/bookings/plan";
import { formatPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

type Which = null | "cancelled" | "no_show" | "undo" | "plan" | "charge";

export interface ActionsBooking {
  id: string;
  code: string;
  version: number;
  status: "confirmed" | "checked_in" | "checked_out" | "cancelled" | "no_show";
  finalPaise: number;
  chargePaise: number | null;
  approvedPaise: number;
  /** recorded but not yet approved */
  waitingPaise: number;
  /** such a booking cannot be edited yet */
  severalTariffs?: boolean;
  refundsApprovedPaise: number;
}

const field = "min-h-11";

/** The buttons on the booking page and the dialogs behind them. Every save goes through a server action. */
export function BookingActions({
  booking,
  locked,
  today,
  providers = [],
}: {
  booking: ActionsBooking;
  locked: LockedRow[];
  today: string;
  providers?: ProviderChoice[];
}) {
  const router = useRouter();
  const [which, setWhich] = useState<Which>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const done = (text: string) => {
    setWhich(null);
    setMessage(text);
    router.refresh();
  };
  const b = booking;
  const final = b.status === "cancelled" || b.status === "no_show";

  function changeStatus(
    status: "confirmed" | "checked_in" | "checked_out",
    reason?: string,
    onError?: (m: string) => void,
  ) {
    startTransition(async () => {
      const r = await setStatusAction({
        bookingId: b.id,
        expectedVersion: b.version,
        status,
        reason,
      });
      if (r.ok) done(r.message ?? "Saved.");
      else if (onError) onError(r.message);
      else setMessage(r.message);
    });
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {!final && !b.severalTariffs ? (
          <Link
            href={`/bookings/${b.id}/edit`}
            className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}
          >
            Edit
          </Link>
        ) : null}
        {b.status === "confirmed" ? (
          <Button
            className={field}
            disabled={pending}
            onClick={() => changeStatus("checked_in")}
          >
            Mark Checked-in
          </Button>
        ) : null}
        {b.status === "checked_in" ? (
          <Button
            className={field}
            disabled={pending}
            onClick={() => changeStatus("checked_out")}
          >
            Mark Checked-out
          </Button>
        ) : null}
        {b.status === "checked_in" || b.status === "checked_out" ? (
          <Button
            variant="outline"
            className={field}
            onClick={() => setWhich("undo")}
          >
            {b.status === "checked_in" ? "Undo check-in" : "Undo check-out"}
          </Button>
        ) : null}
        {!final ? (
          <>
            <Button
              variant="outline"
              className={field}
              onClick={() => setWhich("plan")}
            >
              Change payment plan
            </Button>
            <Button
              variant="outline"
              className={field}
              onClick={() => setWhich("cancelled")}
            >
              Cancel Booking
            </Button>
            <Button
              variant="outline"
              className={field}
              onClick={() => setWhich("no_show")}
            >
              Mark No-show
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              className={field}
              onClick={() => setWhich("charge")}
            >
              Change cancellation charge
            </Button>
            <Button
              variant="outline"
              className={field}
              onClick={() => setWhich("plan")}
            >
              Change payment plan
            </Button>
          </>
        )}
      </div>
      {!final && b.severalTariffs ? (
        <p className="text-sm text-muted-foreground">
          Editing a booking with several tariffs is not ready yet. To change it,
          cancel it and add it again.
        </p>
      ) : null}
      {message ? (
        <p role="status" className="text-sm font-medium">
          {message}
        </p>
      ) : null}

      <Dialog open={which !== null} onOpenChange={(o) => !o && setWhich(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          {which === "undo" ? (
            <UndoDialog b={b} pending={pending} onSubmit={changeStatus} />
          ) : null}
          {which === "cancelled" || which === "no_show" ? (
            <CancelDialog
              key={which}
              kind={which}
              b={b}
              today={today}
              providers={providers}
              onDone={done}
            />
          ) : null}
          {which === "charge" ? (
            <ChargeDialog b={b} locked={locked} onDone={done} />
          ) : null}
          {which === "plan" ? (
            <PlanDialog b={b} locked={locked} onDone={done} />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function UndoDialog({
  b,
  pending,
  onSubmit,
}: {
  b: ActionsBooking;
  pending: boolean;
  onSubmit: (
    s: "confirmed" | "checked_in" | "checked_out",
    reason: string,
    onError: (m: string) => void,
  ) => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const target = b.status === "checked_in" ? "confirmed" : "checked_in";
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {b.status === "checked_in" ? "Undo check-in" : "Undo check-out"}
        </DialogTitle>
        <DialogDescription>
          Use this only if it was marked by mistake. The reason is kept in the
          booking history.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1">
        <Label htmlFor="undo-reason">Reason</Label>
        <Input
          id="undo-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={field}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <Button
        className={field}
        disabled={pending}
        onClick={() => {
          if (reason.trim().length < 5)
            return setError("Please write the reason (at least 5 letters).");
          setError(null);
          onSubmit(target, reason.trim(), setError);
        }}
      >
        Undo
      </Button>
    </>
  );
}

/**
 * Cancel or No-show: how much was received, how much goes back to the guest, and so what the resort keeps. Saying
 * how the refund was paid records it in the same step; "Pay later" leaves it listed as still to be paid.
 */
function CancelDialog({
  kind,
  b,
  today,
  providers,
  onDone,
}: {
  kind: CancelKind;
  b: ActionsBooking;
  today: string;
  providers: ProviderChoice[];
  onDone: (m: string) => void;
}) {
  const [method, setMethod] = useState<"cash" | "upi" | "card" | "later" | "">(
    "",
  );
  const [providerId, setProviderId] = useState("");
  const [providerOther, setProviderOther] = useState("");
  const [idemKey] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(today);
  const received = Math.max(
    b.approvedPaise + b.waitingPaise - b.refundsApprovedPaise,
    0,
  );
  const [refund, setRefund] = useState(received === 0 ? "0" : "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const split = useMemo(
    () => refundSplit(refund, received, b.finalPaise),
    [refund, received, b.finalPaise],
  );
  const needsApproval =
    split.ok &&
    split.refundPaise > Math.max(b.approvedPaise - b.refundsApprovedPaise, 0);

  function submit() {
    setMessage(null);
    const e: Record<string, string> = {};
    if (!split.ok) e.refund = split.problem;
    const refunding = split.ok && split.refundPaise > 0;
    if (refunding && method === "")
      e.method = "Please choose how the refund is paid.";
    if (refunding && (method === "upi" || method === "card") && !providerId)
      e.provider = "Please choose the payment app or card type.";
    setErrors(e);
    if (!split.ok || Object.keys(e).length > 0) return;
    const payNow = refunding && method !== "later" && method !== "";
    startTransition(async () => {
      const r = await cancelBookingAction({
        bookingId: b.id,
        expectedVersion: b.version,
        kind,
        date,
        charge: paiseText(split.keptPaise),
        reason,
        // a no-show charge below the full amount needs a reason: the same one
        chargeChangeReason: reason,
        plan: [],
        ...(payNow
          ? {
              refund: {
                amount: paiseText(split.refundPaise),
                method,
                providerId: method === "cash" ? "" : providerId,
                providerOther,
                idempotencyKey: idemKey,
              },
            }
          : {}),
      });
      if (!r.ok) {
        setMessage(r.message);
        if (r.errors) setErrors(r.errors);
        return;
      }
      const done = r.message ?? "Saved.";
      onDone(
        payNow
          ? `${done} Refund of ${formatPaise(split.refundPaise)} recorded.`
          : refunding
            ? `${done} Refund of ${formatPaise(split.refundPaise)} still to be paid.`
            : done,
      );
    });
  }

  const error = (key: string) =>
    errors[key] ? (
      <p role="alert" className="text-sm text-destructive">
        {errors[key]}
      </p>
    ) : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {kind === "cancelled" ? "Cancel Booking" : "Mark No-show"}
        </DialogTitle>
        <DialogDescription>
          {b.code}. Booking amount {formatPaise(b.finalPaise)}. Only what the
          resort keeps stays as revenue.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-3">
          <dt>Amount received</dt>
          <dd className="text-right font-semibold tabular-nums">
            {formatPaise(received)}
          </dd>
        </dl>
        <div className="grid gap-1">
          <Label htmlFor="cancel-refund">Refund to guest (₹)</Label>
          <Input
            id="cancel-refund"
            inputMode="decimal"
            value={refund}
            onChange={(e) => setRefund(e.target.value)}
            className={field}
            aria-invalid={errors.refund ? true : undefined}
          />
          <p className="text-sm text-muted-foreground">
            Type 0 if nothing goes back.
          </p>
          {error("refund")}
        </div>
        <dl
          className="grid grid-cols-2 gap-1 rounded-lg border p-3"
          data-testid="resort-keeps"
        >
          <dt className="font-medium">Resort keeps</dt>
          <dd className="text-right text-xl font-semibold tabular-nums">
            {split.ok ? formatPaise(split.keptPaise) : "—"}
          </dd>
        </dl>
        {split.ok && split.refundPaise > 0 ? (
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Refund paid by</legend>
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  ["cash", "Cash"],
                  ["upi", "UPI"],
                  ["card", "Card"],
                  ["later", "Pay later"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center justify-center rounded-lg border px-1 text-sm font-medium has-focus-visible:outline-2",
                    method === value
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-background hover:bg-muted",
                  )}
                >
                  <input
                    type="radio"
                    name="refundMethod"
                    value={value}
                    checked={method === value}
                    onChange={() => {
                      setMethod(value);
                      setProviderId("");
                      setProviderOther("");
                    }}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
            {error("method")}
            {method === "upi" || method === "card" ? (
              <div className="grid gap-1">
                <Label htmlFor="cancel-provider">
                  {method === "upi" ? "Payment app" : "Card type"}
                </Label>
                <select
                  id="cancel-provider"
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value)}
                  className="min-h-11 rounded-lg border bg-background px-2 text-base sm:text-sm"
                >
                  <option value="">Choose</option>
                  {providers
                    .filter((p) => p.method === method && p.active)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
                {providers.find((p) => String(p.id) === providerId)?.name ===
                "Other" ? (
                  <Input
                    aria-label="Name of the payment app"
                    placeholder="Name of the payment app"
                    value={providerOther}
                    maxLength={60}
                    onChange={(e) => setProviderOther(e.target.value)}
                    className={field}
                  />
                ) : null}
                {error("provider")}
              </div>
            ) : null}
          </fieldset>
        ) : null}
        {needsApproval ? (
          <p className="rounded-lg border border-waiting/50 bg-waiting-soft px-3 py-2 text-sm">
            Some of this money is not counted yet, so this refund cannot be
            recorded now. Choose Pay later.
          </p>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="cancel-reason">Reason (optional)</Label>
          <Input
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={field}
            aria-invalid={errors.reason ? true : undefined}
          />
          {error("reason")}
        </div>
        <div className="grid gap-1 sm:max-w-56">
          <Label htmlFor="cancel-date">Date</Label>
          <Input
            id="cancel-date"
            type="date"
            value={date}
            max={today}
            onChange={(e) => setDate(e.target.value)}
            className={field}
          />
          {error("date")}
        </div>
        {errors.charge || errors.plan || message ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {errors.charge ?? errors.plan ?? message}
          </p>
        ) : null}
        <Button className="min-h-12" disabled={pending} onClick={submit}>
          {pending ? "Saving…" : buttonText(kind)}
        </Button>
      </div>
    </>
  );
}

function ChargeDialog({
  b,
  locked,
  onDone,
}: {
  b: ActionsBooking;
  locked: LockedRow[];
  onDone: (m: string) => void;
}) {
  const [charge, setCharge] = useState(
    b.chargePaise === null ? "" : String(b.chargePaise / 100),
  );
  const [reason, setReason] = useState("");
  const [rows, setRows] = useState<PlanRowInput[]>([]);
  const [check, setCheck] = useState<EditPlanCheck | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const parsed = useMemo(
    () => parseCharge({ charge }, b.finalPaise),
    [charge, b.finalPaise],
  );

  function submit() {
    const e: Record<string, string> = {};
    if (!parsed.ok) e.charge = parsed.problem;
    if (reason.trim().length < 5)
      e.reason = "Please write the reason (at least 5 letters).";
    if (check && check.problems.length > 0) e.plan = check.problems[0];
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    startTransition(async () => {
      const r = await changeChargeAction({
        bookingId: b.id,
        expectedVersion: b.version,
        charge,
        reason,
        plan: rows,
      });
      if (r.ok) onDone(r.message ?? "Saved.");
      else {
        setMessage(r.message);
        if (r.errors) setErrors(r.errors);
      }
    });
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Change cancellation charge</DialogTitle>
        <DialogDescription>
          {b.code}. This is a correction, so a reason is needed.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="grid gap-1 sm:max-w-56">
          <Label htmlFor="charge-new">New charge (₹)</Label>
          <Input
            id="charge-new"
            inputMode="decimal"
            value={charge}
            onChange={(e) => setCharge(e.target.value)}
            className={field}
          />
          {errors.charge ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.charge}
            </p>
          ) : null}
        </div>
        <div className="grid gap-1">
          <Label htmlFor="charge-reason">Reason</Label>
          <Input
            id="charge-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={field}
          />
          {errors.reason ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.reason}
            </p>
          ) : null}
        </div>
        {parsed.ok ? (
          <PlanChangeSection
            idPrefix="chargeplan"
            bookingId={b.id}
            newAmountDuePaise={parsed.paise}
            locked={locked}
            rows={rows}
            onRows={setRows}
            reason={reason}
            allowMove={false}
            onCheck={(c) => setCheck(c)}
          />
        ) : null}
        {message ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {message}
          </p>
        ) : null}
        <Button className="min-h-12" disabled={pending} onClick={submit}>
          {pending ? "Saving…" : "Save the new charge"}
        </Button>
      </div>
    </>
  );
}

function PlanDialog({
  b,
  locked,
  onDone,
}: {
  b: ActionsBooking;
  locked: LockedRow[];
  onDone: (m: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [rows, setRows] = useState<PlanRowInput[]>([]);
  const [check, setCheck] = useState<EditPlanCheck | null>(null);
  const [move, setMove] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ready = !!check && check.problems.length === 0;

  function submit() {
    startTransition(async () => {
      const r = await changePlanAction({
        bookingId: b.id,
        expectedVersion: b.version,
        reason,
        movePaise: move,
        plan: rows,
      });
      if (r.ok) onDone(r.message ?? "Saved.");
      else setMessage(r.message);
    });
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Change payment plan</DialogTitle>
        <DialogDescription>
          {b.code}. Rows that are already due stay as they are. A reason is
          needed.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="grid gap-1">
          <Label htmlFor="plan-reason">Reason</Label>
          <Input
            id="plan-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={field}
          />
        </div>
        <PlanChangeSection
          idPrefix="planchange"
          bookingId={b.id}
          newAmountDuePaise={null}
          locked={locked}
          rows={rows}
          onRows={setRows}
          reason={reason}
          onCheck={(c, m) => {
            setCheck(c);
            setMove(m);
          }}
        />
        {message ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {message}
          </p>
        ) : null}
        <Button
          className="min-h-12"
          disabled={pending || !ready || reason.trim().length < 5}
          onClick={submit}
        >
          {pending ? "Saving…" : "Save the plan"}
        </Button>
      </div>
    </>
  );
}
