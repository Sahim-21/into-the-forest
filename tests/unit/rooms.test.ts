/** Which room each line gets on screen. RMS-.. */
import { describe, expect, it } from "vitest";
import { assignRooms, overlaps, type Room } from "@/lib/bookings/rooms";

const room = (id: string, stayTypeId = "9", taken = false): Room => ({
  id,
  label: `Room ${id}`,
  stayTypeId,
  taken,
});
const rooms = [room("1", "9", true), room("2"), room("3"), room("B", "6")];
const line = (wanted: string | null = null, stayTypeId = "9") => ({
  stayTypeId,
  wanted,
});
const ids = (lines: ReturnType<typeof line>[]) =>
  assignRooms(rooms, lines).map((c) => c.roomId);

describe("RMS: room choice", () => {
  it("RMS-01: the first free room of the stay type unless one is asked for", () => {
    expect(ids([line()])).toEqual(["2"]);
    expect(ids([line("3")])).toEqual(["3"]);
  });

  it("RMS-02: an asked-for room is kept from the automatic lines, and never given twice", () => {
    expect(ids([line(), line("2")])).toEqual(["3", "2"]);
    expect(assignRooms(rooms, [line("3"), line("3")])).toEqual([
      { roomId: "3", missed: null },
      { roomId: "2", missed: "Room 3" },
    ]);
  });

  it("RMS-03: a taken room is reported and another given; none free gives none", () => {
    expect(assignRooms(rooms, [line("1")])).toEqual([
      { roomId: "2", missed: "Room 1" },
    ]);
    expect(ids([line(), line(), line()])).toEqual(["2", "3", null]);
  });

  it("RMS-04: a room of the stay type chosen before is forgotten quietly", () => {
    expect(assignRooms(rooms, [line("B")])).toEqual([
      { roomId: "2", missed: null },
    ]);
  });

  it("RMS-05: leaving day is free for the next guest; a same-day stay still takes its day", () => {
    const other = { check_in_date: "2027-01-02", check_out_date: "2027-01-04" };
    expect(overlaps("2027-01-04", "2027-01-05", other)).toBe(false);
    expect(overlaps("2027-01-01", "2027-01-02", other)).toBe(false);
    expect(overlaps("2027-01-03", "2027-01-03", other)).toBe(true);
    expect(
      overlaps("2027-01-02", "2027-01-03", {
        check_in_date: "2027-01-02",
        check_out_date: "2027-01-02",
      }),
    ).toBe(true);
  });
});
