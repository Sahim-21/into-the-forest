"use client";

import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import type { RoomChoice } from "@/lib/bookings/rooms";
import { roomsAction, type Rooms } from "@/lib/bookings/rooms-actions";

/** The rooms for these days. Null while unknown; the save then picks a room itself. Change `reload` to ask again. */
export function useRooms(
  from: string,
  to: string,
  bookingId: string | null,
  reload: number,
): Rooms | null {
  const key = `${from}|${to}|${bookingId}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; data: Rooms | null }>();
  useEffect(() => {
    if (!from || !to || to < from) return;
    let live = true;
    roomsAction({ from, to, bookingId })
      .then((data) => live && setLoaded({ key, data }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [from, to, bookingId, key]);
  return loaded?.key === key ? loaded.data : null;
}

export function RoomSelect({
  id,
  label,
  rooms,
  stayTypeId,
  choice,
  onChange,
}: {
  id: string;
  label: string;
  rooms: Rooms | null;
  stayTypeId: string;
  choice: RoomChoice | undefined;
  onChange: (roomId: string) => void;
}) {
  const list = rooms?.rooms.filter((r) => r.stayTypeId === stayTypeId) ?? [];
  const waiting = !stayTypeId
    ? "Choose stay type"
    : !rooms
      ? "Choose dates"
      : list.every((r) => r.taken)
        ? "None free"
        : null;
  return (
    <div className="grid content-start gap-1">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={waiting ? "" : (choice?.roomId ?? "")}
        disabled={!!waiting}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full rounded-lg border border-input bg-background px-2 text-base disabled:opacity-60 md:text-sm"
      >
        {waiting ? <option value="">{waiting}</option> : null}
        {waiting
          ? null
          : list.map((r) => (
              <option key={r.id} value={r.id} disabled={r.taken}>
                {r.label}
                {r.taken ? " (booked)" : ""}
              </option>
            ))}
      </select>
      {!waiting && choice?.missed ? (
        <p role="status" className="text-sm font-medium text-destructive">
          {choice.missed} is not free. Another was selected.
        </p>
      ) : null}
    </div>
  );
}
