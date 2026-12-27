"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { overlaps, type Room } from "@/lib/bookings/rooms";
import { createClient } from "@/lib/supabase/server";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const input = z
  .object({ from: day, to: day, bookingId: z.string().uuid().nullable() })
  .refine((v) => v.to >= v.from);

export interface Rooms {
  rooms: Room[];
  /** the room the booking being edited holds now */
  current: string | null;
}

/** Every room, and whether it is taken on those days (read as the signed-in user: RLS applies). Null if unknown. */
export async function roomsAction(value: unknown): Promise<Rooms | null> {
  await requireUser();
  const p = input.safeParse(value);
  if (!p.success) return null;
  const { from, to, bookingId } = p.data;
  const supabase = await createClient();
  const last = to > from ? to : `${from}~`;
  const [units, taken, mine] = await Promise.all([
    supabase
      .from("accommodation_units")
      .select("id, unit_label, stay_type_id")
      .eq("active", true)
      .order("unit_label"),
    supabase
      .from("booking_unit_allocations")
      .select("unit_id, booking_id, check_in_date, check_out_date")
      .eq("status", "active")
      .lte("check_in_date", last.slice(0, 10))
      .gte("check_out_date", from),
    bookingId
      ? supabase
          .from("booking_unit_allocations")
          .select("unit_id")
          .eq("booking_id", bookingId)
          .eq("status", "active")
          .limit(1)
      : null,
  ]);
  if (units.error || taken.error || mine?.error) return null;
  const busy = new Set(
    taken.data
      .filter((a) => a.booking_id !== bookingId && overlaps(from, to, a))
      .map((a) => a.unit_id),
  );
  return {
    rooms: units.data.map((u) => ({
      id: u.id,
      label: u.unit_label,
      stayTypeId: String(u.stay_type_id),
      taken: busy.has(u.id),
    })),
    current: mine?.data?.[0]?.unit_id ?? null,
  };
}
