import "server-only";
import { cancelledRow, type CancelledRow } from "@/lib/cancellations/model";
import type { IsoDate } from "@/lib/dates";
import { createClient } from "@/lib/supabase/server";

/**
 * Reads cancelled bookings and booking revenue as the signed-in person, straight from the existing tables and the
 * booking_financials view (no new database function). Long lists are read a page at a time.
 */
export type Loaded<T> = { ok: true; data: T } | { ok: false };

const PAGE = 1000;
/** ids per request for the money figures, so the address never gets too long */
const CHUNK = 200;
/** a safety stop: far more cancellations than a resort has in any period */
const MAX_ROWS = 20000;

export async function loadCancellations(
  from: IsoDate | null,
  to: IsoDate | null,
): Promise<Loaded<CancelledRow[]>> {
  try {
    const supabase = await createClient();
    const bookings = [];
    for (let start = 0; start < MAX_ROWS; start += PAGE) {
      let q = supabase
        .from("bookings")
        .select(
          "id, booking_code, guest_name, status, cancellation_date, final_amount_paise, amount_due_paise, cancellation_reason",
        )
        .in("status", ["cancelled", "no_show"])
        .order("cancellation_date", { ascending: false })
        .order("booking_code", { ascending: false })
        .range(start, start + PAGE - 1);
      if (from) q = q.gte("cancellation_date", from);
      if (to) q = q.lte("cancellation_date", to);
      const { data, error } = await q;
      if (error || !data) return { ok: false };
      bookings.push(...data);
      if (data.length < PAGE) break;
    }
    const money = new Map<
      string,
      { approved: number; waiting: number; refunded: number }
    >();
    for (let i = 0; i < bookings.length; i += CHUNK) {
      const { data, error } = await supabase
        .from("booking_financials")
        .select(
          "booking_id, approved_paise, waiting_paise, refunds_approved_paise",
        )
        .in(
          "booking_id",
          bookings.slice(i, i + CHUNK).map((b) => b.id),
        );
      if (error || !data) return { ok: false };
      for (const f of data)
        money.set(String(f.booking_id), {
          approved: Number(f.approved_paise ?? 0),
          waiting: Number(f.waiting_paise ?? 0),
          refunded: Number(f.refunds_approved_paise ?? 0),
        });
    }
    return {
      ok: true,
      data: bookings.map((b) => {
        const m = money.get(b.id);
        return cancelledRow({
          id: b.id,
          code: b.booking_code,
          guestName: b.guest_name,
          status: b.status === "no_show" ? "no_show" : "cancelled",
          cancelledOn: b.cancellation_date ?? "",
          bookingPaise: Number(b.final_amount_paise ?? 0),
          chargePaise: Number(b.amount_due_paise ?? 0),
          reason: b.cancellation_reason,
          approvedPaise: m?.approved ?? 0,
          waitingPaise: m?.waiting ?? 0,
          refundedPaise: m?.refunded ?? 0,
        });
      }),
    };
  } catch {
    return { ok: false };
  }
}

/** Revenue of the bookings made in a period: full amounts, and only the charge for cancelled ones. */
export async function loadRevenue(
  from: IsoDate,
  to: IsoDate,
): Promise<Loaded<{ revenuePaise: number; bookings: number }>> {
  try {
    const supabase = await createClient();
    let revenuePaise = 0;
    let bookings = 0;
    for (let start = 0; start < MAX_ROWS * 5; start += PAGE) {
      const { data, error } = await supabase
        .from("bookings")
        .select("amount_due_paise")
        .gte("booking_date", from)
        .lte("booking_date", to)
        .order("id")
        .range(start, start + PAGE - 1);
      if (error || !data) return { ok: false };
      for (const b of data) revenuePaise += Number(b.amount_due_paise ?? 0);
      bookings += data.length;
      if (data.length < PAGE) break;
    }
    return { ok: true, data: { revenuePaise, bookings } };
  } catch {
    return { ok: false };
  }
}
