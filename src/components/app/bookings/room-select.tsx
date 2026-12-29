"use client";

import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import type { RoomChoice } from "@/lib/bookings/rooms";
import { roomsAction, type Rooms } from "@/lib/bookings/rooms-actions";

/** The rooms for these days. Null while unknown. Change `reload` to ask again. */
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
  usedElsewhere = [],
  error,
  onClaim,
}: {
  id: string;
  label: string;
  rooms: Rooms | null;
  stayTypeId: string;
  choice: RoomChoice | undefined;
  onChange: (roomId: string) => void;
  /** rooms picked on the other tariff lines */
  usedElsewhere?: (string | null)[];
  error?: string;
  /** given where a held room may be booked for its agent; elsewhere a held room cannot be picked */
  onClaim?: (claimed: boolean) => void;
}) {
  const list = rooms?.rooms.filter((r) => r.stayTypeId === stayTypeId) ?? [];
  const waiting = !stayTypeId
    ? "Choose stay type"
    : !rooms
      ? "Choose dates"
      : list.every((r) => r.taken || (r.heldBy && !onClaim))
        ? "None free"
        : null;
  // the room that is picked, also while its hold has not been claimed
  const [picked, setPicked] = useState("");
  const heldRoom = list.find((r) => r.id === picked && r.heldBy);
  return (
    <div className="grid content-start gap-1">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={waiting ? "" : (choice?.roomId ?? heldRoom?.id ?? "")}
        disabled={!!waiting}
        onChange={(e) => {
          setPicked(e.target.value);
          onClaim?.(false);
          onChange(e.target.value);
        }}
        aria-invalid={error ? true : undefined}
        className="min-h-11 w-full rounded-lg border border-input bg-background px-2 text-base disabled:opacity-60 md:text-sm"
      >
        <option value="">{waiting ?? "Choose room"}</option>
        {waiting
          ? null
          : list.map((r) => {
              const elsewhere = usedElsewhere.includes(r.id);
              return (
                <option
                  key={r.id}
                  value={r.id}
                  disabled={r.taken || elsewhere || (!!r.heldBy && !onClaim)}
                >
                  {r.label}
                  {r.taken
                    ? " (booked)"
                    : elsewhere
                      ? " (chosen above)"
                      : r.heldBy
                        ? ` (held by ${r.heldBy})`
                        : ""}
                </option>
              );
            })}
      </select>
      {!waiting && onClaim && choice?.heldBy ? (
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-5"
            checked={!!choice.roomId}
            onChange={(e) => onClaim(e.target.checked)}
          />
          This booking is {choice.heldBy}&apos;s
        </label>
      ) : null}
      {!waiting && choice?.missed ? (
        <p role="status" className="text-sm font-medium text-destructive">
          {choice.missed} is not free. Please choose another.
        </p>
      ) : null}
      {error && !choice?.roomId ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
