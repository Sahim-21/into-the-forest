"use server";

import { revalidatePath } from "next/cache";
import { linesBooking } from "@/lib/bookings/new-booking";
import { fieldErrors, type FieldErrors } from "@/lib/auth/schemas";
import { requireUser } from "@/lib/auth/session";
import {
  cancelBooking,
  cancelWithRefund,
  changeCancellationCharge,
  createBookingWithAdvance,
  planPreview,
  setBookingStatus,
  setPaymentSchedule,
  updateBooking,
  updateBookingWithUnit,
  upsertCoEntry,
  upsertGuest,
  upsertProvider,
} from "@/lib/db/actions";
import type { Result } from "@/lib/db/call";
import { createClient } from "@/lib/supabase/server";
import { todayIst } from "@/lib/dates";
import {
  checkCancel,
  optionalReason,
  parseCharge,
} from "@/lib/bookings/cancel";
import {
  buildPayload,
  buildPlanRows,
  paiseText,
  previewAmounts,
  rupees,
  validateBooking,
} from "@/lib/bookings/form";
import {
  checkEditPlan,
  isPlanPreview,
  planNeed,
  type PlanPreview,
} from "@/lib/bookings/plan";
import {
  cancelSchema,
  chargeChangeSchema,
  guestFormSchema,
  planChangeSchema,
  saveEditBookingSchema,
  saveNewBookingSchema,
  statusSchema,
} from "@/lib/bookings/schemas";
import { queueSheetSync } from "@/lib/sheets/trigger";

/**
 * Server actions for the booking, guest and payment-app screens (M4). Each one:
 *  1. checks on the server that the caller is a signed-in, active user;
 *  2. re-validates what the browser sent (shape with zod, then the same plain rules the form uses);
 *  3. calls the database function with THE USER'S OWN LOGIN (never the secret key).
 * The database checks everything again, recalculates every amount and enforces every business rule. Messages are plain
 * English; no database detail is ever shown. Money is whole paise.
 */
export type ActionResult<T extends object = object> =
  | ({ ok: true; message?: string } & T)
  | { ok: false; message: string; errors?: Record<string, string> };

const fail = (message: string, errors?: Record<string, string>) => ({
  ok: false as const,
  message,
  errors,
});
const CHECK = "Please check the form.";

function asFail(r: Extract<Result<unknown>, { ok: false }>) {
  return fail(r.message);
}

const zodFail = (e: import("zod").ZodError) => fail(CHECK, fieldErrors(e));

// ------------------------------------------------------------------ bookings
export async function createBookingAction(
  input: unknown,
): Promise<ActionResult<{ id: string; code: string; duplicate: boolean }>> {
  await requireUser();
  const p = saveNewBookingSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  const {
    values,
    lines,
    advance,
    idempotencyKey,
    unitIds = [],
    holdIds = [],
  } = p.data;
  const paid = advance ? rupees(advance.amount, null) : null;
  if (advance) {
    if (!paid || "error" in paid || paid.paise <= 0)
      return fail(CHECK, { advance: "Please enter a valid advance amount." });
  }
  let built;
  if (lines) {
    const checked = linesBooking(values, lines);
    if (!checked.ok)
      return fail(CHECK, checked.errors as Record<string, string>);
    built = checked.booking;
  } else {
    const errors = validateBooking(values, { mode: "create" });
    if (Object.keys(errors).length > 0)
      return fail(CHECK, errors as Record<string, string>);
    built = buildPayload(values, "create");
  }
  const { payload, plan } = built;
  // the chosen rooms travel with the booking, or with each of its tariff lines
  const tariffs = (payload as { tariffs?: { unit_id?: string }[] }).tariffs;
  if (tariffs)
    tariffs.forEach((t, i) => {
      const unit = unitIds[i];
      if (unit) t.unit_id = unit;
    });
  else if (unitIds[0]) (payload as { unit_id?: string }).unit_id = unitIds[0];
  // the agents' holds this booking is made for
  if (holdIds.length) (payload as { hold_ids?: string[] }).hold_ids = holdIds;
  // names agents typed since the last look block their rooms
  const { refreshHoldsFor } = await import("@/lib/sheets/service");
  await refreshHoldsFor(values.checkInDate, values.checkOutDate);
  // saved together with its advance (if any), and the units are given in the same step: if the money cannot be
  // recorded or no unit is free, no booking is made either
  const r = await createBookingWithAdvance(
    payload,
    plan,
    advance && paid && "paise" in paid
      ? {
          amount_paise: paid.paise,
          method: advance.method,
          provider_id:
            advance.method === "cash" || advance.providerId === ""
              ? null
              : Number(advance.providerId),
          provider_other: advance.providerOther.trim() || null,
          payment_date: values.bookingDate,
        }
      : null,
    idempotencyKey,
  );
  if (!r.ok) return asFail(r);
  const d = r.data as { id: string; booking_code: string; duplicate?: boolean };
  queueSheetSync(d.id);
  revalidatePath("/bookings");
  revalidatePath("/pending");
  revalidatePath("/dashboard");
  return {
    ok: true,
    id: d.id,
    code: d.booking_code,
    duplicate: d.duplicate === true,
    message: `Booking ${d.booking_code} saved.`,
  };
}

/** The booking as the database holds it, for the checks below (read as the signed-in user: RLS applies). */
async function currentBooking(id: string) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("bookings")
    .select(
      "id, version, status, final_amount_paise, amount_due_paise, cancellation_charge_paise",
    )
    .eq("id", id)
    .maybeSingle();
  return data;
}

export async function planPreviewAction(
  bookingId: string,
  newAmountDuePaise: number | null,
): Promise<ActionResult<{ preview: PlanPreview }>> {
  await requireUser();
  if (!/^[0-9a-f-]{36}$/i.test(bookingId))
    return fail("That booking was not found.");
  if (
    newAmountDuePaise !== null &&
    (!Number.isSafeInteger(newAmountDuePaise) || newAmountDuePaise < 0)
  ) {
    return fail("That amount is not valid.");
  }
  const r = await planPreview(bookingId, newAmountDuePaise ?? undefined);
  if (!r.ok) return asFail(r);
  if (!isPlanPreview(r.data))
    return fail("We could not work out the plan. Please try again.");
  return { ok: true, preview: r.data };
}

export async function updateBookingAction(
  input: unknown,
): Promise<ActionResult<{ version: number }>> {
  await requireUser();
  const p = saveEditBookingSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  const { bookingId, expectedVersion, values, sendPlan, movePaise, unitId } =
    p.data;
  const cur = await currentBooking(bookingId);
  if (!cur) return fail("We could not find that booking.");
  if (cur.status === "cancelled" || cur.status === "no_show") {
    return fail(
      "A cancelled booking cannot be edited. Its charge can be changed from the booking page.",
    );
  }
  const a = previewAmounts(values);
  const amountChanged = a.ok && a.finalPaise !== cur.final_amount_paise;
  const errors = validateBooking(values, { mode: "edit", amountChanged });
  if (Object.keys(errors).length > 0)
    return fail(CHECK, errors as Record<string, string>);
  const { payload, plan } = buildPayload(values, "edit");

  let planRows: ReturnType<typeof buildPlanRows> | undefined;
  if (sendPlan || amountChanged || movePaise > 0) {
    const pv = await planPreview(bookingId, a.ok ? a.finalPaise : undefined);
    if (!pv.ok) return asFail(pv);
    if (!isPlanPreview(pv.data))
      return fail("We could not work out the plan. Please try again.");
    const c = checkEditPlan(pv.data, values.plan, {
      movePaise,
      reason: values.changeReason,
    });
    if (c.problems.length > 0)
      return fail(c.problems[0], { plan: c.problems[0] });
    planRows = plan;
  }
  const rest = {
    plan: planRows,
    moveOverduePaise: movePaise,
    reason:
      values.changeReason.trim() === ""
        ? undefined
        : values.changeReason.trim(),
  };
  // names agents typed since the last look block their rooms
  const { refreshHoldsFor } = await import("@/lib/sheets/service");
  await refreshHoldsFor(values.checkInDate, values.checkOutDate);
  const r = unitId
    ? await updateBookingWithUnit(
        bookingId,
        expectedVersion,
        payload,
        unitId,
        rest,
      )
    : await updateBooking(bookingId, expectedVersion, payload, rest);
  if (!r.ok) return asFail(r);
  queueSheetSync(bookingId);
  revalidatePath("/bookings");
  revalidatePath(`/bookings/${bookingId}`);
  const d = r.data as { version?: number };
  return {
    ok: true,
    version: d.version ?? expectedVersion + 1,
    message: "The booking was saved.",
  };
}

/** How much of this booking's plan is actually backed by approved money, for the "Verify" button on each plan row. */
export async function verifyPlanAction(
  bookingId: string,
): Promise<ActionResult<{ netCollectedPaise: number }>> {
  await requireUser();
  if (!/^[0-9a-f-]{36}$/i.test(bookingId))
    return fail("Save the booking first to check payments.");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("booking_financials")
    .select("net_collection_paise")
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (error) return fail("We could not check the payments. Please try again.");
  return { ok: true, netCollectedPaise: data?.net_collection_paise ?? 0 };
}

export async function setStatusAction(input: unknown): Promise<ActionResult> {
  await requireUser();
  const p = statusSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  const r = await setBookingStatus(
    p.data.bookingId,
    p.data.expectedVersion,
    p.data.status,
    p.data.reason?.trim() || undefined,
  );
  if (!r.ok) return asFail(r);
  queueSheetSync(p.data.bookingId);
  revalidatePath("/bookings");
  revalidatePath(`/bookings/${p.data.bookingId}`);
  return { ok: true, message: "The status was changed." };
}

export async function cancelBookingAction(
  input: unknown,
): Promise<ActionResult> {
  await requireUser();
  const p = cancelSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  // the reason is optional; a no-show charge reason falls back to it
  const v = {
    ...p.data,
    reason: optionalReason(p.data.reason),
    chargeChangeReason: optionalReason(
      p.data.chargeChangeReason.trim() || p.data.reason,
    ),
  };
  const cur = await currentBooking(v.bookingId);
  if (!cur || cur.final_amount_paise === null)
    return fail("We could not find that booking.");
  const charge = parseCharge({ charge: v.charge }, cur.final_amount_paise);
  if (!charge.ok) return fail(CHECK, { charge: charge.problem });
  const pv = await planPreview(v.bookingId, charge.paise);
  if (!pv.ok) return asFail(pv);
  if (!isPlanPreview(pv.data))
    return fail("We could not work out the plan. Please try again.");
  // the cancel screen has no payment plan: whatever still has to be planned becomes one row due today
  const toPlan = planNeed(pv.data, 0).rowsMustTotalPaise;
  const values =
    v.plan.length === 0 && toPlan > 0
      ? {
          ...v,
          plan: [
            {
              label: "Cancellation charge",
              dueDate: pv.data.today,
              amount: paiseText(toPlan),
            },
          ],
        }
      : v;
  const c = checkCancel(values, {
    finalPaise: cur.final_amount_paise,
    today: todayIst(),
    preview: pv.data,
  });
  if (Object.keys(c.errors).length > 0) return fail(CHECK, c.errors);
  const paid = v.refund ? rupees(v.refund.amount, null) : null;
  if (v.refund) {
    if (!paid || "error" in paid || paid.paise <= 0)
      return fail(CHECK, { refund: "Please enter the refund amount." });
  }
  const cancelled = {
    kind: v.kind,
    date: v.date,
    chargePaise: charge.paise,
    reason: v.reason.trim(),
    plan: buildPlanRows(values.plan),
  };
  const r =
    v.refund && paid && "paise" in paid
      ? await cancelWithRefund(v.bookingId, v.expectedVersion, {
          ...cancelled,
          chargeChangeReason: v.chargeChangeReason.trim(),
          idempotencyKey: v.refund.idempotencyKey,
          refund: {
            amount_paise: paid.paise,
            method: v.refund.method,
            provider_id:
              v.refund.method === "cash" || v.refund.providerId === ""
                ? null
                : Number(v.refund.providerId),
            provider_other: v.refund.providerOther.trim() || null,
            refund_date: v.date,
          },
        })
      : await cancelBooking(v.bookingId, v.expectedVersion, {
          ...cancelled,
          chargeChangeReason:
            v.chargeChangeReason.trim() === ""
              ? undefined
              : v.chargeChangeReason.trim(),
        });
  if (!r.ok) return asFail(r);
  queueSheetSync(v.bookingId);
  revalidatePath("/bookings");
  revalidatePath(`/bookings/${v.bookingId}`);
  revalidatePath("/refunds");
  return {
    ok: true,
    message:
      v.kind === "cancelled"
        ? "The booking was cancelled."
        : "The booking was marked as no-show.",
  };
}

export async function changeChargeAction(
  input: unknown,
): Promise<ActionResult> {
  await requireUser();
  const p = chargeChangeSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  const v = p.data;
  const cur = await currentBooking(v.bookingId);
  if (!cur || cur.final_amount_paise === null)
    return fail("We could not find that booking.");
  if (cur.status !== "cancelled" && cur.status !== "no_show")
    return fail("Only a cancelled or no-show booking has a charge.");
  const charge = parseCharge({ charge: v.charge }, cur.final_amount_paise);
  if (!charge.ok) return fail(CHECK, { charge: charge.problem });
  const pv = await planPreview(v.bookingId, charge.paise);
  if (!pv.ok) return asFail(pv);
  if (!isPlanPreview(pv.data))
    return fail("We could not work out the plan. Please try again.");
  const c = checkCancel(
    {
      kind: cur.status,
      reason: v.reason,
      date: todayIst(),
      charge: v.charge,
      chargeChangeReason: v.reason,
      plan: v.plan,
    },
    {
      finalPaise: cur.final_amount_paise,
      today: todayIst(),
      preview: pv.data,
      forChange: true,
    },
  );
  if (Object.keys(c.errors).length > 0) return fail(CHECK, c.errors);
  const r = await changeCancellationCharge(
    v.bookingId,
    v.expectedVersion,
    charge.paise,
    v.reason.trim(),
    buildPlanRows(v.plan),
  );
  if (!r.ok) return asFail(r);
  revalidatePath(`/bookings/${v.bookingId}`);
  return { ok: true, message: "The cancellation charge was changed." };
}

export async function changePlanAction(input: unknown): Promise<ActionResult> {
  await requireUser();
  const p = planChangeSchema.safeParse(input);
  if (!p.success) return zodFail(p.error);
  const v = p.data;
  const pv = await planPreview(v.bookingId);
  if (!pv.ok) return asFail(pv);
  if (!isPlanPreview(pv.data))
    return fail("We could not work out the plan. Please try again.");
  const c = checkEditPlan(pv.data, v.plan, {
    movePaise: v.movePaise,
    reason: v.reason,
  });
  if (c.problems.length > 0)
    return fail(c.problems[0], { plan: c.problems[0] });
  const r = await setPaymentSchedule(
    v.bookingId,
    v.expectedVersion,
    buildPlanRows(v.plan),
    v.reason.trim(),
    v.movePaise,
  );
  if (!r.ok) return asFail(r);
  revalidatePath(`/bookings/${v.bookingId}`);
  return { ok: true, message: "The payment plan was changed." };
}

// -------------------------------------------------------------------- guests
export interface GuestSuggestion {
  id: string;
  fullName: string;
  mobile: string;
  bookings: number;
}

/** Guests who match a typed mobile number or name, for "Use this guest" (duplicate suggestions). */
export async function findGuestsAction(
  text: string,
): Promise<GuestSuggestion[]> {
  await requireUser();
  const q = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  const digits = q.replace(/\D/g, "");
  if (
    q.length < 3 ||
    (digits.length > 0 && digits.length < 3 && !/[a-z]/i.test(q))
  )
    return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("guest_list", {
    p_q: q,
    p_limit: 5,
    p_offset: 0,
  });
  if (error || !data) return [];
  return data.map((g) => ({
    id: g.guest_id,
    fullName: g.full_name,
    mobile: g.mobile,
    bookings: Number(g.bookings),
  }));
}

export interface GuestFormState {
  ok?: boolean;
  message?: string;
  errors?: FieldErrors;
}

export async function saveGuestAction(
  _prev: GuestFormState | undefined,
  fd: FormData,
): Promise<GuestFormState> {
  await requireUser();
  const raw = Object.fromEntries(
    ["id", "fullName", "mobile", "email", "address", "notes"].map((k) => [
      k,
      String(fd.get(k) ?? ""),
    ]),
  );
  const p = guestFormSchema.safeParse({
    ...raw,
    id: raw.id === "" ? undefined : raw.id,
  });
  if (!p.success) return { message: CHECK, errors: fieldErrors(p.error) };
  if (p.data.fullName.trim() === "")
    return {
      message: CHECK,
      errors: { fullName: "Please enter the guest's name." },
    };
  const r = await upsertGuest({
    id: p.data.id,
    fullName: p.data.fullName,
    mobile: p.data.mobile,
    email: p.data.email.trim() === "" ? undefined : p.data.email,
    address: p.data.address.trim() === "" ? undefined : p.data.address,
    notes: p.data.notes.trim() === "" ? undefined : p.data.notes,
  });
  if (!r.ok) return { message: r.message };
  revalidatePath("/guests");
  if (p.data.id) revalidatePath(`/guests/${p.data.id}`);
  return { ok: true, message: p.data.id ? "Saved." : "The guest was added." };
}

// ------------------------------------------------------- quick add and settings
/** "+ add new" inside the booking form: an Agent or Partner name, usable at once. */
export async function quickAddCoEntryAction(
  categoryId: number,
  name: string,
  mobile: string,
): Promise<ActionResult<{ id: string; name: string }>> {
  await requireUser();
  const n = String(name ?? "").trim();
  if (!Number.isInteger(categoryId) || categoryId < 1)
    return fail("Please choose the category first.");
  if (n === "" || n.length > 120)
    return fail("Please enter the name (up to 120 letters).");
  const r = await upsertCoEntry({
    categoryId,
    name: n,
    mobile:
      String(mobile ?? "")
        .trim()
        .slice(0, 20) || undefined,
  });
  if (!r.ok) return asFail(r);
  return {
    ok: true,
    id: String(r.data),
    name: n,
    message: "The name was added.",
  };
}

export interface ProviderState {
  ok?: boolean;
  message?: string;
  errors?: FieldErrors;
}

export async function saveProviderAction(
  _prev: ProviderState | undefined,
  fd: FormData,
): Promise<ProviderState> {
  await requireUser();
  const name = String(fd.get("name") ?? "").trim();
  const method = String(fd.get("method") ?? "");
  const idRaw = String(fd.get("id") ?? "");
  if (name === "" || name.length > 60)
    return {
      message: CHECK,
      errors: { name: "Please enter the name (up to 60 letters)." },
    };
  if (method !== "upi" && method !== "card")
    return { message: CHECK, errors: { method: "Please choose UPI or Card." } };
  if (idRaw !== "" && !/^\d{1,5}$/.test(idRaw))
    return { message: "That app was not found." };
  const r = await upsertProvider({
    id: idRaw === "" ? undefined : Number(idRaw),
    method,
    name,
    active:
      fd.get("active") === "on" || fd.get("active") === "true" || idRaw === "",
  });
  if (!r.ok) return { message: r.message };
  revalidatePath("/settings/payment-apps");
  return { ok: true, message: idRaw === "" ? "The app was added." : "Saved." };
}
