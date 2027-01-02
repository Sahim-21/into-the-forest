/**
 * The spreadsheet sync (migration 38 and src/lib/sheets), with a stand-in for Google. SHS-..
 * sheets-sync.live.test.ts runs the same code against the real spreadsheets.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { createBooking, dateOffset, setupWorld, type World } from "./fixtures";
import {
  bookGlass,
  bookingState,
  bookWithUnit,
  cancelBooking,
  fakeSheets,
  moveBooking,
  testStore,
} from "./sheets-support";
import { syncBooking, type SyncDeps } from "@/lib/sheets/sync";
import {
  dateLabel,
  occupiedDays,
  tabTitle,
  BANNER_ROWS,
  headerRowOf,
} from "@/lib/sheets/grid";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

function setup() {
  const fake = fakeSheets();
  const deps: SyncDeps = {
    store: testStore(w),
    sheets: fake.api,
    ownerSheetId: "owner",
    availabilitySheetId: "availability",
  };
  return { fake, deps, sync: (id: string) => syncBooking(deps, id) };
}
const label = async (offset: number) =>
  dateLabel(await dateOffset(w.db, offset));
/** Every booking here gets its own days, so no test sees another's cells. */
let next = 10;
const freeDays = () => (next += 40);

describe("SHS: spreadsheet sync", () => {
  it("SHS-01: name and yellow for the owner, Booked on yellow for availability; no version, stamp or history change", async () => {
    const { fake, sync } = setup();
    const at = freeDays();
    const id = await bookWithUnit(w, "Asha Rao", at, 2);
    const before = await bookingState(w, id);
    expect(await sync(id)).toEqual({ status: "synced", cellsWritten: 4 });
    const days = [await label(at), await label(at + 1)];
    expect(fake.marked("owner")).toEqual(
      days.map((d) => `Couple Room 1 | ${d} | Asha Rao`),
    );
    expect(fake.marked("availability")).toEqual(
      days.map((d) => `Couple Room 1 | ${d} | Booked`),
    );
    const after = await bookingState(w, id);
    expect(after).toEqual({
      ...before,
      status: "synced",
      attempts: 1,
      written: true,
    });
  });

  it("SHS-02: a stay across two months makes both tabs, each with every date and unit", async () => {
    const { fake, sync } = setup();
    // the first stay over a month end at least 100 days ahead of the other tests' days
    let at = 700;
    while (!(await dateOffset(w.db, at + 1)).endsWith("-01")) at++;
    const id = await bookWithUnit(w, "Two Months", at, 2);
    expect((await sync(id)).status).toBe("synced");
    const [a, b] = [await dateOffset(w.db, at), await dateOffset(w.db, at + 1)];
    const titles = [a, b].map((d) =>
      tabTitle(Number(d.slice(0, 4)), Number(d.slice(5, 7))),
    );
    for (const book of ["owner", "availability"]) {
      expect(fake.tabsOf(book).map((t) => t.title)).toEqual(titles);
    }
    expect(fake.marked("owner")).toEqual([
      `Couple Room 1 | ${dateLabel(a)} | Two Months`,
      `Couple Room 1 | ${dateLabel(b)} | Two Months`,
    ]);
    const grid = await fake.api.values("owner", titles[0]);
    expect(headerRowOf(grid)).toHaveLength(Number(a.slice(8)) + 1);
    // the banner, the date row, four stay types and ten units
    expect(grid).toHaveLength(BANNER_ROWS + 1 + 4 + 10);
  });

  it("SHS-03: a cancelled booking's cells are cleared in both", async () => {
    const { fake, sync } = setup();
    const id = await bookWithUnit(w, "Cancels Later", freeDays(), 2);
    await sync(id);
    await cancelBooking(w, id);
    expect((await sync(id)).status).toBe("synced");
    expect(fake.marked("owner")).toEqual([]);
    expect(fake.marked("availability")).toEqual([]);
  });

  it("SHS-04: clearing an old booking does not blank a unit another booking has since taken", async () => {
    const { fake, sync } = setup();
    const at = freeDays();
    const first = await bookWithUnit(w, "First", at);
    await sync(first);
    await cancelBooking(w, first);
    const second = await bookWithUnit(w, "Second", at);
    await sync(second);
    await sync(first); // late
    expect(fake.marked("owner")).toEqual([
      `Couple Room 1 | ${await label(at)} | Second`,
    ]);
  });

  it("SHS-05: moving the dates clears the old cell and writes the new one", async () => {
    const { fake, sync } = setup();
    const at = freeDays();
    const id = await bookWithUnit(w, "Mover", at);
    await sync(id);
    await moveBooking(w, id, at + 3);
    await sync(id);
    expect(fake.marked("owner")).toEqual([
      `Couple Room 1 | ${await label(at + 3)} | Mover`,
    ]);
  });

  it("SHS-06: a booking without units is marked synced and no sheet is touched", async () => {
    const { fake, sync } = setup();
    const b = await createBooking(w, { checkInOffset: freeDays() });
    expect(await sync(b.id)).toEqual({ status: "synced", cellsWritten: 0 });
    expect(fake.state.calls).toBe(0);
    expect((await bookingState(w, b.id)).status).toBe("synced");
  });

  it("SHS-07: a booking edited during the write stays 'pending'", async () => {
    const { deps, fake } = setup();
    const id = await bookWithUnit(w, "Changes", freeDays());
    const write = fake.api.batchUpdate;
    let edited = false;
    fake.api.batchUpdate = async (book, requests) => {
      await write(book, requests);
      if (edited) return;
      edited = true;
      await w.db.q(
        `update public.bookings set guest_name = 'Changed' where id = $1`,
        [id],
      );
    };
    expect((await syncBooking(deps, id)).status).toBe("pending");
    expect(await bookingState(w, id)).toMatchObject({
      status: "pending",
      attempts: 0,
      written: false,
    });
  });

  it("SHS-08: a Google error on the second sheet is returned, not thrown, and recorded as 'failed'", async () => {
    const { fake, sync } = setup();
    const id = await bookWithUnit(w, "Unlucky", freeDays());
    const { version } = await bookingState(w, id);
    fake.state.failOn = "availability";
    expect(await sync(id)).toMatchObject({ status: "failed" });
    expect(await bookingState(w, id)).toMatchObject({
      status: "failed",
      attempts: 1,
      written: false,
      version,
    });
  });

  it("SHS-09: staff and visitors cannot call the sync functions", async () => {
    for (const who of [
      { role: "authenticated" as const, uid: w.manager },
      { role: "anon" as const },
    ]) {
      for (const sql of [
        `select public.sheets_units()`,
        `select public.sheets_sync_snapshot('${w.guestId}')`,
        `select public.mark_sheets_sync('${w.guestId}', 1, 'synced')`,
      ]) {
        await expectDbError(
          w.db.as(who, () => w.db.q(sql)),
          "permission denied",
        );
      }
    }
  });

  it("SHS-11: a stay type's only unit of the same name reads 'Unit 1', and is written there", async () => {
    const { fake, sync } = setup();
    const at = freeDays();
    const id = await bookGlass(w, "Dorm Guest", at);
    expect((await sync(id)).status).toBe("synced");
    expect(fake.marked("owner")).toEqual([
      `Unit 1 | ${await label(at)} | Dorm Guest`,
    ]);
    const [tab] = fake.tabsOf("owner");
    const names = (await fake.api.values("owner", tab.title)).map((r) => r[0]);
    expect(names.filter((n) => n.startsWith("Glass Dormitory"))).toHaveLength(
      1,
    );
    expect(names[names.indexOf("Unit 1") - 1]).toMatch(/^Glass Dormitory/);
    await cancelBooking(w, id);
    await sync(id);
    expect(fake.marked("owner")).toEqual([]);
  });

  it("SHS-10: days are counted as the database counts them", () => {
    expect(occupiedDays("2027-01-31", "2027-02-02")).toEqual([
      "2027-01-31",
      "2027-02-01",
    ]);
    expect(occupiedDays("2027-03-05", "2027-03-05")).toEqual(["2027-03-05"]);
  });
});
