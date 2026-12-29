/** Which room each line gets on screen. RMS-.. */
import { describe, expect, it } from "vitest";
import { chosenRooms, overlaps, type Room } from "@/lib/bookings/rooms";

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
describe("RMS: room choice", () => {
  it("RMS-01: nothing is picked for staff", () => {
    expect(chosenRooms(rooms, [line(), line()])).toEqual([
      { roomId: null, missed: null },
      { roomId: null, missed: null },
    ]);
  });

  it("RMS-02: a free pick is kept; the same room cannot be on two lines", () => {
    expect(chosenRooms(rooms, [line("3"), line("3")])).toEqual([
      { roomId: "3", missed: null },
      { roomId: null, missed: "Room 3" },
    ]);
  });

  it("RMS-03: a taken room is dropped and reported", () => {
    expect(chosenRooms(rooms, [line("1")])).toEqual([
      { roomId: null, missed: "Room 1" },
    ]);
  });

  it("RMS-04: a room of the stay type chosen before is forgotten quietly", () => {
    expect(chosenRooms(rooms, [line("B")])).toEqual([
      { roomId: null, missed: null },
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

describe("rooms an agent holds", () => {
  const held: Room[] = [
    {
      id: "h",
      label: "Block 2",
      stayTypeId: "1",
      taken: false,
      heldBy: "Kamal",
      holdIds: ["a", "b"],
    },
  ];

  it("cannot be chosen until the booking is said to be that agent's", () => {
    const line = { stayTypeId: "1", wanted: "h" };
    expect(chosenRooms(held, [line])).toEqual([
      { roomId: null, missed: null, heldBy: "Kamal", holdIds: [] },
    ]);
    expect(chosenRooms(held, [{ ...line, claim: true }])).toEqual([
      { roomId: "h", missed: null, heldBy: "Kamal", holdIds: ["a", "b"] },
    ]);
  });
});
