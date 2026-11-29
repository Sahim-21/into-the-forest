"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createBookingAction,
  findGuestsAction,
  type GuestSuggestion,
} from "@/lib/bookings/actions";
import type { FormOptions } from "@/lib/bookings/data";
import {
  paiseText,
  suggestDueDates,
  validateBooking,
  type BookingFormValues,
  type FormErrors,
} from "@/lib/bookings/form";
import {
  bookingTotals,
  emptyLine,
  lineTotal,
  linesBooking,
  planFromAdvance,
  stayFor,
  type TariffLine,
} from "@/lib/bookings/new-booking";
import { formatPaise } from "@/lib/money";
import type { ProviderChoice } from "@/lib/payments/form";
import { cn } from "@/lib/utils";

const PAYMENT_TYPES = [
  ["cash", "Cash"],
  ["upi", "UPI"],
  ["card", "Card"],
] as const;
type PaymentType = (typeof PAYMENT_TYPES)[number][0];

/** Cash / UPI / Card as large buttons. */
function PaymentTypePicker({
  name,
  label,
  value,
  onChange,
  error,
  className,
}: {
  name: string;
  label: string;
  value: PaymentType | "";
  onChange: (value: PaymentType) => void;
  error?: string;
  className?: string;
}) {
  return (
    <fieldset className={cn("grid content-start gap-1", className)}>
      <legend className="mb-1 text-sm leading-none font-medium">{label}</legend>
      <div className="grid auto-cols-fr grid-flow-col gap-2">
        {PAYMENT_TYPES.map(([choice, text]) => (
          <label
            key={choice}
            className={cn(
              "flex min-h-11 cursor-pointer items-center justify-center rounded-lg border px-1 text-sm font-medium whitespace-nowrap has-focus-visible:outline-2",
              value === choice
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-background hover:bg-muted",
            )}
          >
            <input
              type="radio"
              name={name}
              value={choice}
              checked={value === choice}
              onChange={() => onChange(choice)}
              className="sr-only"
            />
            {text}
          </label>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

const field = "min-h-11";
const select =
  "min-h-11 w-full rounded-lg border border-input bg-background px-2 text-base md:text-sm";
const card = "rounded-xl border bg-card p-3";
// tariff | room type | people | line total | remove
const lineGrid =
  "grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_0.6fr_1fr_2.75rem]";

function Field({
  id,
  label,
  error,
  children,
  className,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid content-start gap-1", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-err`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Add Booking on one screen: guest, stay dates, one or more tariff lines, then the total, advance, balance and how the
 * advance was paid. A balance above zero keeps the booking on the Pending screen.
 *
 * Saving uses the same server action as before. Two things on this screen go further than the database does today:
 * - two or more tariff lines are saved together as one booking (database function create_booking_lines);
 * - the advance is recorded as a payment in the same step as the booking (create_booking_with_advance), so there is
 *   nothing more to press. The balance has no payment type here: it stays in Pending and is paid off from there.
 */
export function NewBookingForm({
  options,
  providers = [],
  initial,
}: {
  options: FormOptions;
  providers?: ProviderChoice[];
  initial: BookingFormValues;
}) {
  const router = useRouter();
  const [v, setV] = useState<BookingFormValues>(initial);
  const [lines, setLines] = useState<(TariffLine & { key: number })[]>([
    { ...emptyLine(), key: 0 },
  ]);
  const [nextKey, setNextKey] = useState(1);
  const [advance, setAdvance] = useState("");
  const [paymentType, setPaymentType] = useState<PaymentType | "">("");
  const [providerId, setProviderId] = useState("");
  const [providerOther, setProviderOther] = useState("");
  const [errors, setErrors] = useState<FormErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [idemKey] = useState(() => crypto.randomUUID());
  const [suggestions, setSuggestions] = useState<GuestSuggestion[]>([]);

  const set = (patch: Partial<BookingFormValues>) =>
    setV((x) => ({ ...x, ...patch }));
  const setLine = (key: number, patch: Partial<TariffLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const stay = stayFor(v.checkInDate, v.checkOutDate);
  const days = stay?.days ?? null;
  const daysText =
    days === null ? "" : ` (${days} ${days === 1 ? "day" : "days"})`;
  const totals = bookingTotals(lines, days, v, advance);
  const severalLines = lines.length > 1;
  const hasAdvance = (totals.advancePaise ?? 0) > 0;
  const needsProvider = paymentType === "upi" || paymentType === "card";
  const otherProvider =
    providers.find((p) => String(p.id) === providerId)?.name === "Other";

  // guests who already have this mobile number: "Use this guest"
  const canSuggest = !v.guestId && v.guestMobile.replace(/\D/g, "").length >= 5;
  useEffect(() => {
    if (!canSuggest) return;
    let live = true;
    const t = setTimeout(() => {
      findGuestsAction(v.guestMobile).then((g) => live && setSuggestions(g));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [v.guestMobile, canSuggest]);
  const shownSuggestions = canSuggest ? suggestions : [];

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const first = lines[0];
    const values: BookingFormValues = {
      ...v,
      tariff: first.tariff,
      stayTypeId: first.stayTypeId,
      pax: first.pax,
      // charged by the day; the times are not asked for on this screen
      pricingMethod: stay?.pricingMethod ?? "per_person_per_night",
      checkInTime: stay?.checkInTime ?? v.checkInTime,
      checkOutTime: stay?.checkOutTime ?? v.checkOutTime,
      plan:
        totals.advancePaise !== null && totals.balancePaise !== null
          ? planFromAdvance(
              totals.advancePaise,
              totals.balancePaise,
              v.bookingDate,
              v.checkInDate,
            )
          : v.plan,
    };
    const sent = lines.map(({ tariff, stayTypeId, pax }) => ({
      tariff,
      stayTypeId,
      pax,
    }));
    let errs: FormErrors;
    if (severalLines) {
      const checked = linesBooking(values, sent);
      errs = checked.ok ? {} : checked.errors;
    } else errs = validateBooking(values, { mode: "create" });
    if (totals.advanceProblem) errs.advance = totals.advanceProblem;
    if (hasAdvance && paymentType === "")
      errs.paymentType = "Please choose how the advance was paid.";
    if (hasAdvance && needsProvider && !providerId)
      errs.provider = "Please choose the payment app or card type.";
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      setMessage(
        errs.resortId ??
          errs.lines ??
          (errs.coCategoryId
            ? "This booking cannot be saved: the database has no default booking source."
            : undefined) ??
          errs.amount ??
          errs.plan ??
          "Please check the highlighted fields.",
      );
      return;
    }
    startTransition(async () => {
      const res = await createBookingAction({
        values,
        idempotencyKey: idemKey,
        ...(severalLines ? { lines: sent } : {}),
        ...(hasAdvance && paymentType !== ""
          ? {
              advance: {
                amount: paiseText(totals.advancePaise!),
                method: paymentType,
                providerId: needsProvider ? providerId : "",
                providerOther: needsProvider ? providerOther : "",
              },
            }
          : {}),
      });
      if (!res.ok) {
        setMessage(res.message);
        if (res.errors) setErrors(res.errors);
        return;
      }
      router.push(`/bookings/${res.id}?saved=1`);
    });
  }

  const invalid = (key: string) => (errors[key] ? true : undefined);

  return (
    <form
      onSubmit={submit}
      className="grid max-w-5xl gap-2.5"
      noValidate
      aria-label="Add booking"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">Add Booking</h1>
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <Label htmlFor="bookingDate" className="whitespace-nowrap">
              Booking date
            </Label>
            <Input
              id="bookingDate"
              type="date"
              value={v.bookingDate}
              onChange={(e) => set({ bookingDate: e.target.value })}
              aria-invalid={invalid("bookingDate")}
              className={cn(field, "w-44 bg-background")}
            />
          </div>
          {errors.bookingDate ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.bookingDate}
            </p>
          ) : null}
        </div>
      </div>

      {message ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-rejected-soft px-3 py-2 text-sm font-medium"
        >
          {message}
        </p>
      ) : null}

      {/* guest and dates */}
      <div className={cn(card, "grid gap-x-3 gap-y-2 md:grid-cols-2")}>
        <Field id="guestName" label="Name" error={errors.guestName}>
          <Input
            id="guestName"
            value={v.guestName}
            maxLength={120}
            readOnly={!!v.guestId}
            onChange={(e) => set({ guestName: e.target.value })}
            aria-invalid={invalid("guestName")}
            className={field}
          />
        </Field>
        <Field
          id="guestMobile"
          label="Mobile number"
          error={errors.guestMobile}
        >
          <div className="flex gap-2">
            <Input
              id="guestMobile"
              inputMode="tel"
              autoComplete="off"
              value={v.guestMobile}
              readOnly={!!v.guestId}
              onChange={(e) => set({ guestMobile: e.target.value })}
              aria-invalid={invalid("guestMobile")}
              className={field}
            />
            {v.guestId ? (
              <Button
                type="button"
                variant="outline"
                className={field}
                onClick={() =>
                  set({
                    guestId: null,
                    guestName: "",
                    guestMobile: "",
                    guestEmail: "",
                  })
                }
              >
                Change guest
              </Button>
            ) : null}
          </div>
        </Field>
        {shownSuggestions.length > 0 ? (
          <ul
            className="flex flex-wrap gap-2 md:col-span-2"
            aria-label="Guests with this mobile number"
          >
            {shownSuggestions.map((g) => (
              <li key={g.id}>
                <Button
                  type="button"
                  variant="outline"
                  className={field}
                  onClick={() =>
                    set({
                      guestId: g.id,
                      guestName: g.fullName,
                      guestMobile: g.mobile,
                    })
                  }
                >
                  Use {g.fullName} · {g.mobile}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <Field id="checkInDate" label="Check-in" error={errors.checkInDate}>
          <Input
            id="checkInDate"
            type="date"
            value={v.checkInDate}
            onChange={(e) =>
              set({
                checkInDate: e.target.value,
                plan: suggestDueDates(v.plan, e.target.value),
              })
            }
            aria-invalid={invalid("checkInDate")}
            className={field}
          />
        </Field>
        <Field id="checkOutDate" label="Check-out" error={errors.checkOutDate}>
          <Input
            id="checkOutDate"
            type="date"
            value={v.checkOutDate}
            min={v.checkInDate || undefined}
            onChange={(e) => set({ checkOutDate: e.target.value })}
            aria-invalid={invalid("checkOutDate")}
            className={field}
          />
        </Field>
      </div>

      {/* tariff lines */}
      <div className={cn(card, "grid gap-3")}>
        <ul className="grid gap-3" aria-label="Tariffs">
          {lines.map((line, i) => {
            const n = i === 0 ? "" : ` ${i + 1}`;
            const total = lineTotal(line, days);
            return (
              <li key={line.key} className={lineGrid}>
                <Field
                  id={`tariff-${line.key}`}
                  label={`Tariff per person per day (₹)${n}`}
                  error={i === 0 ? errors.tariff : undefined}
                >
                  <Input
                    id={`tariff-${line.key}`}
                    inputMode="decimal"
                    value={line.tariff}
                    onChange={(e) =>
                      setLine(line.key, { tariff: e.target.value })
                    }
                    aria-invalid={i === 0 ? invalid("tariff") : undefined}
                    className={field}
                  />
                </Field>
                <Field
                  id={`stay-${line.key}`}
                  label={`Stay type${n}`}
                  error={i === 0 ? errors.stayTypeId : undefined}
                >
                  <select
                    id={`stay-${line.key}`}
                    value={line.stayTypeId}
                    onChange={(e) =>
                      setLine(line.key, { stayTypeId: e.target.value })
                    }
                    aria-invalid={i === 0 ? invalid("stayTypeId") : undefined}
                    className={select}
                  >
                    <option value="">Choose</option>
                    {options.stayTypes
                      .filter((s) => s.active)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field
                  id={`pax-${line.key}`}
                  label={`PAX${n}`}
                  error={i === 0 ? errors.pax : undefined}
                >
                  <Input
                    id={`pax-${line.key}`}
                    inputMode="numeric"
                    value={line.pax}
                    onChange={(e) => setLine(line.key, { pax: e.target.value })}
                    aria-invalid={i === 0 ? invalid("pax") : undefined}
                    className={field}
                  />
                </Field>
                <div className="grid gap-1">
                  <span className="text-sm font-medium">
                    Total{n}
                    {daysText}
                  </span>
                  <output className="flex min-h-11 items-center rounded-lg bg-muted px-3 font-semibold tabular-nums">
                    {total === null ? "—" : formatPaise(total)}
                  </output>
                </div>
                {i === 0 ? (
                  <span className="hidden md:block" />
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="col-span-2 min-h-11 md:col-span-1"
                    aria-label={`Remove tariff ${i + 1}`}
                    onClick={() =>
                      setLines((ls) => ls.filter((l) => l.key !== line.key))
                    }
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-start gap-3">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={lines.length >= 10}
            onClick={() => {
              setLines((ls) => [...ls, { ...emptyLine(), key: nextKey }]);
              setNextKey((k) => k + 1);
            }}
          >
            <Plus aria-hidden="true" />
            Add another tariff
          </Button>
          <details className="min-w-0 flex-1 open:basis-full">
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
              More: email, extra charges, discount, remarks
            </summary>
            <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
              {v.guestId ? null : (
                <Field
                  id="guestEmail"
                  label="Email"
                  error={errors.guestEmail}
                  className="sm:col-span-2"
                >
                  <Input
                    id="guestEmail"
                    type="email"
                    value={v.guestEmail}
                    onChange={(e) => set({ guestEmail: e.target.value })}
                    aria-invalid={invalid("guestEmail")}
                    className={field}
                  />
                </Field>
              )}
              <Field id="extra" label="Extra charges (₹)">
                <Input
                  id="extra"
                  inputMode="decimal"
                  value={v.extra}
                  onChange={(e) => set({ extra: e.target.value })}
                  className={field}
                />
              </Field>
              <Field id="extraNote" label="Extra charges for">
                <Input
                  id="extraNote"
                  value={v.extraNote}
                  maxLength={200}
                  onChange={(e) => set({ extraNote: e.target.value })}
                  className={field}
                />
              </Field>
              <Field id="discount" label="Discount (₹)">
                <Input
                  id="discount"
                  inputMode="decimal"
                  value={v.discount}
                  onChange={(e) => set({ discount: e.target.value })}
                  className={field}
                />
              </Field>
              <Field
                id="finalOverride"
                label="Change total to (₹)"
                error={errors.finalOverride}
              >
                <Input
                  id="finalOverride"
                  inputMode="decimal"
                  value={v.finalOverride}
                  onChange={(e) =>
                    set({
                      finalOverride: e.target.value,
                      changeFinal: e.target.value.trim() !== "",
                    })
                  }
                  aria-invalid={invalid("finalOverride")}
                  className={field}
                />
              </Field>
              {v.changeFinal ? (
                <Field
                  id="adjustmentReason"
                  label="Why is the total changed?"
                  error={errors.adjustmentReason}
                  className="sm:col-span-2"
                >
                  <Input
                    id="adjustmentReason"
                    value={v.adjustmentReason}
                    maxLength={300}
                    onChange={(e) => set({ adjustmentReason: e.target.value })}
                    aria-invalid={invalid("adjustmentReason")}
                    className={field}
                  />
                </Field>
              ) : null}
              <Field id="remarks" label="Remarks" className="sm:col-span-2">
                <Input
                  id="remarks"
                  value={v.remarks}
                  maxLength={1000}
                  onChange={(e) => set({ remarks: e.target.value })}
                  className={field}
                />
              </Field>
            </div>
          </details>
        </div>
      </div>

      {/* total; advance with how it was paid; the balance (paid off later, from Pending); Save */}
      <div className={cn(card, "grid gap-2.5")}>
        <div className="grid items-start gap-x-3 gap-y-2.5 sm:grid-cols-[1fr_1fr_1.5fr]">
          <div className="grid gap-1 sm:col-start-1 sm:row-start-1">
            <span className="text-sm font-medium">Total amount{daysText}</span>
            <output
              className="flex min-h-11 items-center text-2xl font-semibold tabular-nums"
              data-testid="final-amount"
            >
              {totals.totalPaise === null
                ? "—"
                : formatPaise(totals.totalPaise)}
            </output>
          </div>
          <Field
            id="advance"
            label="Advance (₹)"
            error={errors.advance ?? totals.advanceProblem ?? undefined}
            className="sm:col-start-2 sm:row-start-1"
          >
            <Input
              id="advance"
              inputMode="decimal"
              value={advance}
              onChange={(e) => setAdvance(e.target.value)}
              aria-invalid={invalid("advance")}
              className={field}
            />
          </Field>
          <div className="grid content-start gap-2 sm:col-start-3 sm:row-start-1">
            <PaymentTypePicker
              name="paymentType"
              label="Advance paid by"
              value={paymentType}
              onChange={(choice) => {
                setPaymentType(choice);
                setProviderId("");
                setProviderOther("");
              }}
              error={errors.paymentType}
            />
            {needsProvider ? (
              <>
                <select
                  id="provider"
                  aria-label={
                    paymentType === "upi" ? "Payment app" : "Card type"
                  }
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value)}
                  aria-invalid={invalid("provider")}
                  className={select}
                >
                  <option value="">
                    {paymentType === "upi"
                      ? "Choose payment app"
                      : "Choose card type"}
                  </option>
                  {providers
                    .filter((p) => p.method === paymentType && p.active)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
                {otherProvider ? (
                  <Input
                    aria-label="Name of the payment app or card"
                    placeholder="Name of the payment app or card"
                    value={providerOther}
                    maxLength={60}
                    onChange={(e) => setProviderOther(e.target.value)}
                    className={field}
                  />
                ) : null}
                {errors.provider ? (
                  <p role="alert" className="text-sm text-destructive">
                    {errors.provider}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="grid content-start gap-1 sm:col-start-2 sm:row-start-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm leading-none font-medium">Balance</span>
              {totals.balancePaise === null ? null : totals.balancePaise > 0 ? (
                <span className="text-xs leading-none font-medium text-pending">
                  Will show in Pending
                </span>
              ) : (
                <span className="text-xs leading-none font-medium text-approved">
                  Paid in full
                </span>
              )}
            </div>
            <output
              className="flex min-h-11 items-center rounded-lg bg-muted px-3 font-semibold tabular-nums"
              data-testid="balance"
            >
              {totals.balancePaise === null
                ? "—"
                : formatPaise(totals.balancePaise)}
            </output>
          </div>
          <div className="flex gap-3 self-start pt-[1.125rem] sm:col-start-3 sm:row-start-2">
            <Button
              type="submit"
              className="min-h-11 flex-1 text-base"
              disabled={pending}
            >
              {pending ? "Saving…" : "Save booking"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 px-5 text-base"
              disabled={pending}
              onClick={() => router.push("/bookings")}
            >
              Cancel
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
