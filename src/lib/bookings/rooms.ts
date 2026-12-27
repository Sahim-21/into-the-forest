/**
 * Which room each tariff line gets on screen. The database has the last word when the booking is saved.
 */
import { occupiedDays } from "@/lib/sheets/grid";

export interface Room {
  id: string;
  label: string;
  stayTypeId: string;
  taken: boolean;
}

/** True when a stay already booked covers any day of the stay being entered. */
export function overlaps(
  from: string,
  to: string,
  other: { check_in_date: string; check_out_date: string },
): boolean {
  const mine = new Set(occupiedDays(from, to));
  return occupiedDays(other.check_in_date, other.check_out_date).some((d) =>
    mine.has(d),
  );
}

export interface RoomChoice {
  /** null until staff pick a room that can be had */
  roomId: string | null;
  /** the room that was picked and cannot be had */
  missed: string | null;
}

/**
 * What each tariff line holds. Nothing is picked for staff. A pick is dropped when the room is taken, is already on an
 * earlier line, or belongs to a stay type the line no longer has.
 */
export function chosenRooms(
  rooms: readonly Room[],
  lines: readonly { stayTypeId: string; wanted: string | null }[],
): RoomChoice[] {
  const used = new Set<string>();
  return lines.map((line) => {
    const room = rooms.find(
      (r) => r.id === line.wanted && r.stayTypeId === line.stayTypeId,
    );
    if (!room) return { roomId: null, missed: null };
    if (room.taken || used.has(room.id))
      return { roomId: null, missed: room.label };
    used.add(room.id);
    return { roomId: room.id, missed: null };
  });
}
