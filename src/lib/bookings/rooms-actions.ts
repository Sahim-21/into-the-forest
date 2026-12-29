"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { overlaps, type Room } from "@/lib/bookings/rooms";
import { occupiedDays } from "@/lib/sheets/grid";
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
  // what agents have typed in the sheet since the last look
  const { refreshHoldsFor } = await import("@/lib/sheets/service");
  await refreshHoldsFor(from, to);
  const [units, taken, mine, holds] = await Promise.all([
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
    supabase
      .from("room_holds")
      .select("id, unit_id, day, held_by")
      .eq("status", "active")
      .gte("day", from)
      .lte("day", last.slice(0, 10))
      .order("day"),
  ]);
  if (units.error || taken.error || mine?.error || holds.error) return null;
  const days = new Set(occupiedDays(from, to));
  const held = holds.data.filter((h) => days.has(h.day));
  const busy = new Set(
    taken.data
      .filter((a) => a.booking_id !== bookingId && overlaps(from, to, a))
      .map((a) => a.unit_id),
  );
  return {
    rooms: units.data.map((u) => {
      const mineHeld = held.filter((h) => h.unit_id === u.id);
      return {
        id: u.id,
        label: u.unit_label,
        stayTypeId: String(u.stay_type_id),
        taken: busy.has(u.id),
        ...(mineHeld.length && {
          heldBy: [...new Set(mineHeld.map((h) => h.held_by))].join(", "),
          holdIds: mineHeld.map((h) => h.id),
        }),
      };
    }),
    current: mine?.data?.[0]?.unit_id ?? null,
  };
}
