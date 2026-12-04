"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addMoneyAction,
  addSplitPaymentAction,
  updateWaitingAction,
} from "@/lib/payments/actions";
import {
  METHOD_LABELS,
  PAYMENT_METHODS,
  checkSplit,
  emptySplit,
  methodsFor,
  REFUND_QUICK_REASONS,
  validateMoney,
  type FormErrors,
  type Method,
  type MoneyFormValues,
  type ProviderChoice,
  type RefundFigures,
  type SplitAmounts,
  refundHelp,
} from "@/lib/payments/form";
import { paiseText } from "@/lib/bookings/form";
import { formatPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

const field = "min-h-11";
const toggle = (on: boolean) =>
  cn(
    "min-h-12 rounded-xl border-2 px-4 py-2 text-base font-medium transition-colors",
    on
      ? "border-primary bg-primary text-primary-foreground"
      : "border-input bg-background hover:bg-muted",
  );
const Err = ({ text }: { text?: string }) =>
  text ? (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  ) : null;

export interface MoneyBookingInfo {
  id: string;
  code: string;
  guestName: string;
  resortName: string | null;
  statusText: string;
  /** straight from the database view; used only to word the helper buttons */
  pendingPaise: number;
  refund: RefundFigures;
}

/**
 * Add Payment / Add Refund / change a waiting one (UI spec 3.7, 3.8). The screen sends inputs only; the database
 * decides the limits and the rules and has the final say. Add stays disabled until the uploads finish and is protected
 * against double taps (one save key per form; pressing twice returns the same record).
 */
export function MoneyForm({
  kind,
  mode,
  booking,
  providers,
  initial,
  today,
  edit,
}: {
  kind: "payment" | "refund";
  mode: "create" | "edit";
  booking: MoneyBookingInfo;
  providers: ProviderChoice[];
  initial: MoneyFormValues;
  today: string;
  edit?: { id: string; version: number };
}) {
  const router = useRouter();
  const [v, setV] = useState<MoneyFormValues>(initial);
  const [editReason, setEditReason] = useState("");
  const [errors, setErrors] = useState<FormErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [idemKey] = useState(() => crypto.randomUUID());
  // split payment: part in cash, the rest by UPI and/or card (Add Payment only)
  const canSplit = kind === "payment" && mode === "create";
  const [split, setSplit] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<SplitAmounts>(emptySplit);
  const [splitKeys] = useState(() => ({
    cash: crypto.randomUUID(),
    upi: crypto.randomUUID(),
    card: crypto.randomUUID(),
  }));
  const splitTotal = (() => {
    const c = checkSplit(splitAmounts);
    return c.ok ? c.totalPaise : null;
  })();
  const set = (patch: Partial<MoneyFormValues>) =>
    setV((x) => ({ ...x, ...patch }));
  const word = kind === "payment" ? "payment" : "refund";

  function submitSplit() {
    const c = checkSplit(splitAmounts);
    const errs: FormErrors = c.ok ? {} : { ...c.errors };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date))
      errs.date = "Please enter the payment date.";
    else if (v.date > today)
      errs.date = "The payment date cannot be in the future.";
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setMessage(errs.split ?? "Please check the highlighted fields.");
      return;
    }
    startTransition(async () => {
      const res = await addSplitPaymentAction({
        bookingId: booking.id,
        amounts: splitAmounts,
        date: v.date,
        time: v.time,
        idempotencyKeys: splitKeys,
      });
      if (!res.ok) {
        setMessage(res.message);
        if (res.errors) setErrors(res.errors);
        return;
      }
      router.push(`/bookings/${booking.id}?tab=payments`);
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (split) return submitSplit();
    const errs = validateMoney(v, {
      kind,
      today,
      files: 0,
      providers,
    });
    if (mode === "edit" && editReason.trim().length < 5)
      errs.editReason =
        "Please write why you are changing it (at least 5 letters).";
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setMessage("Please check the highlighted fields.");
      return;
    }
    startTransition(async () => {
      const res =
        mode === "create"
          ? await addMoneyAction({
              kind,
              values: v,
              files: [],
              idempotencyKey: idemKey,
            })
          : await updateWaitingAction({
              kind,
              id: edit!.id,
              expectedVersion: edit!.version,
              values: v,
              reason: editReason,
            });
      if (!res.ok) {
        setMessage(res.message);
        if (res.errors) setErrors(res.errors);
        return;
      }
      if (mode === "create") {
        const r = res as { id: string; warnings: string[] };
        const q = new URLSearchParams({ saved: "1" });
        if (r.warnings.length > 0) q.set("warn", r.warnings.join(","));
        router.push(`/${kind}s/${r.id}?${q.toString()}`);
      } else {
        router.push(`/${kind}s/${edit!.id}?saved=1`);
      }
    });
  }

  return (
    <form
      onSubmit={submit}
      className="grid max-w-2xl gap-6"
      noValidate
      aria-label={mode === "create" ? `Add ${word}` : `Change ${word}`}
    >
      <section
        className="grid gap-1 rounded-xl border bg-card p-4"
        aria-label="Booking"
      >
        <p className="font-semibold">{booking.code}</p>
        <p className="text-sm text-muted-foreground">
          {booking.guestName}
          {booking.resortName ? ` · ${booking.resortName}` : ""} ·{" "}
          {booking.statusText}
        </p>
        {kind === "payment" ? (
          <p className="text-sm">
            Pending Amount {formatPaise(booking.pendingPaise)}
          </p>
        ) : (
          <ul className="grid gap-0.5 text-sm" aria-label="Refund figures">
            {refundHelp(booking.refund).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        )}
      </section>

      {message ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-rejected-soft px-3 py-2 text-sm font-medium"
        >
          {message}
        </p>
      ) : null}

      {split ? null : (
        <div className="grid gap-1 sm:max-w-72">
          <Label htmlFor="amount">Amount (₹)</Label>
          <Input
            id="amount"
            inputMode="decimal"
            value={v.amount}
            onChange={(e) => set({ amount: e.target.value })}
            aria-invalid={errors.amount ? true : undefined}
            className={field}
          />
          {mode === "create" &&
          kind === "payment" &&
          booking.pendingPaise > 0 ? (
            <Button
              type="button"
              variant="outline"
              className={cn(field, "justify-self-start")}
              onClick={() => set({ amount: paiseText(booking.pendingPaise) })}
            >
              Fill pending {formatPaise(booking.pendingPaise)}
            </Button>
          ) : null}
          {mode === "create" &&
          kind === "refund" &&
          booking.refund.mostPaise > 0 ? (
            <Button
              type="button"
              variant="outline"
              className={cn(field, "justify-self-start")}
              onClick={() =>
                set({ amount: paiseText(booking.refund.mostPaise) })
              }
            >
              Fill the most you can refund{" "}
              {formatPaise(booking.refund.mostPaise)}
            </Button>
          ) : null}
          <Err text={errors.amount} />
        </div>
      )}

      <div className="grid gap-2">
        <p className="font-medium">
          {kind === "payment" ? "Payment Method" : "Refund Method"}
        </p>
        <div
          className="grid grid-cols-2 gap-3 sm:grid-cols-5"
          role="group"
          aria-label="Method"
        >
          {methodsFor(initial.method).map((m: Method) => (
            <button
              key={m}
              type="button"
              aria-pressed={!split && v.method === m}
              className={toggle(!split && v.method === m)}
              onClick={() => {
                setSplit(false);
                set({ method: m, providerId: "", providerOther: "" });
              }}
            >
              {METHOD_LABELS[m]}
            </button>
          ))}
          {canSplit ? (
            <button
              type="button"
              aria-pressed={split}
              className={toggle(split)}
              onClick={() => {
                setSplit(true);
                setErrors({});
              }}
            >
              Split
            </button>
          ) : null}
        </div>
        <Err text={errors.method} />
      </div>

      {split ? (
        <section className="grid gap-3" aria-label="Split payment">
          <p className="text-sm text-muted-foreground">
            Enter how much was paid each way. Leave a box empty if it was not
            used.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {PAYMENT_METHODS.map((m) => (
              <div key={m} className="grid content-start gap-1">
                <Label htmlFor={`split-${m}`}>{METHOD_LABELS[m]} (₹)</Label>
                <Input
                  id={`split-${m}`}
                  inputMode="decimal"
                  value={splitAmounts[m]}
                  onChange={(e) =>
                    setSplitAmounts((s) => ({ ...s, [m]: e.target.value }))
                  }
                  aria-invalid={errors[`split_${m}`] ? true : undefined}
                  className={field}
                />
                <Err text={errors[`split_${m}`]} />
              </div>
            ))}
          </div>
          <p className="text-sm font-medium" data-testid="split-total">
            Total {splitTotal === null ? "—" : formatPaise(splitTotal)}
            {booking.pendingPaise > 0
              ? ` of ${formatPaise(booking.pendingPaise)} pending`
              : ""}
          </p>
          <Err text={errors.split} />
        </section>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="date">
            {kind === "payment" ? "Payment date" : "Refund date"}
          </Label>
          <Input
            id="date"
            type="date"
            value={v.date}
            max={today}
            onChange={(e) => set({ date: e.target.value })}
            aria-invalid={errors.date ? true : undefined}
            className={field}
          />
          <Err text={errors.date} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="time">Time (optional)</Label>
          <Input
            id="time"
            type="time"
            value={v.time}
            onChange={(e) => set({ time: e.target.value })}
            aria-invalid={errors.time ? true : undefined}
            className={field}
          />
          <Err text={errors.time} />
        </div>
      </div>

      {kind === "refund" ? (
        <div className="grid gap-2">
          <Label htmlFor="reason">Reason for the refund</Label>
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label="Quick reasons"
          >
            {REFUND_QUICK_REASONS.map((r) => (
              <Button
                key={r}
                type="button"
                variant="outline"
                className={field}
                onClick={() => set({ reason: r })}
              >
                {r}
              </Button>
            ))}
          </div>
          <Input
            id="reason"
            value={v.reason}
            maxLength={500}
            onChange={(e) => set({ reason: e.target.value })}
            aria-invalid={errors.reason ? true : undefined}
            className={field}
          />
          <Err text={errors.reason} />
        </div>
      ) : null}

      {mode === "edit" ? (
        <div className="grid gap-1">
          <Label htmlFor="editReason">Why are you changing it?</Label>
          <Input
            id="editReason"
            value={editReason}
            maxLength={500}
            onChange={(e) => setEditReason(e.target.value)}
            aria-invalid={errors.editReason ? true : undefined}
            className={field}
          />
          <Err text={errors.editReason} />
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          className="min-h-12 px-6 text-base"
          disabled={pending}
        >
          {pending
            ? "Saving…"
            : mode === "create"
              ? kind === "payment"
                ? "Add Payment"
                : "Add Refund"
              : "Save changes"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-12 px-6 text-base"
          disabled={pending}
          onClick={() =>
            router.push(
              mode === "edit"
                ? `/${kind}s/${edit!.id}`
                : `/bookings/${booking.id}?tab=payments`,
            )
          }
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
