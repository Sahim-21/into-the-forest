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
  /** null when nothing is free, or the line has no stay type yet */
  roomId: string | null;
  /** the room that was asked for and cannot be had */
  missed: string | null;
}

/**
 * Rooms asked for are given first; every other line then gets the first free one of its stay type, in the same order
 * as the database. No room is given to two lines.
 */
export function assignRooms(
  rooms: readonly Room[],
  lines: readonly { stayTypeId: string; wanted: string | null }[],
): RoomChoice[] {
  const used = new Set<string>();
  const asked = lines.map((line) => {
    const room = rooms.find(
      (r) => r.id === line.wanted && r.stayTypeId === line.stayTypeId,
    );
    if (!room) return { room: null, missed: null };
    if (room.taken || used.has(room.id))
      return { room: null, missed: room.label };
    used.add(room.id);
    return { room: room.id, missed: null };
  });
  return lines.map((line, i) => {
    let roomId = asked[i].room;
    if (!roomId) {
      roomId =
        rooms.find(
          (r) =>
            r.stayTypeId === line.stayTypeId && !r.taken && !used.has(r.id),
        )?.id ?? null;
      if (roomId) used.add(roomId);
    }
    return { roomId, missed: asked[i].missed };
  });
}
