/**
 * The spreadsheet sync against the REAL Google Sheets, with bookings from a local database. Runs only when
 * SHEETS_LIVE_TEST=1. It makes the tabs June 2099 and July 2099 in both spreadsheets and deletes them at the end;
 * it refuses to start if they are already there. Set SHEETS_LIVE_DUMP to a file path to keep what the tabs held.
 */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupWorld, type World } from "./fixtures";
import {
  bookGlass,
  bookingState,
  bookWithUnit,
  cancelBooking,
  testStore,
} from "./sheets-support";
import { googleSheets } from "@/lib/sheets/api";
import { getAccessToken } from "@/lib/sheets/auth";
import { syncBooking, type SyncDeps } from "@/lib/sheets/sync";
import { refreshHolds } from "@/lib/sheets/holds";
import { cellAt } from "@/lib/sheets/grid";

const LIVE = process.env.SHEETS_LIVE_TEST === "1";
const TABS = ["June 2099", "July 2099"];
const BLOCKS = "Wooden Cottage \u2013 12 Sharing";

interface Cell {
  text: string;
  yellow: boolean;
}

describe.skipIf(!LIVE)("SHL: the real spreadsheets", () => {
  let w: World;
  let deps: SyncDeps;
  let books: { owner: string; availability: string };
  let ours = false;
  const dump: Record<string, unknown> = {};

  const read = async (spreadsheetId: string, title: string) => {
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?includeGridData=true&ranges=${encodeURIComponent(`'${title}'`)}&fields=sheets.data.rowData.values(formattedValue,effectiveFormat.backgroundColor)`,
      { headers: { authorization: `Bearer ${await getAccessToken()}` } },
    );
    const body = await res.json();
    return (body.sheets[0].data[0].rowData as { values?: never[] }[]).map(
      (row) =>
        (row.values ?? []).map(
          (v: {
            formattedValue?: string;
            effectiveFormat?: {
              backgroundColor?: Record<string, number>;
            };
          }): Cell => {
            const bg = v.effectiveFormat?.backgroundColor ?? {};
            return {
              text: v.formattedValue ?? "",
              yellow: bg.red === 1 && bg.green === 1 && !bg.blue,
            };
          },
        ),
    );
  };
  /** Keeps a copy of all four tabs and returns their marked cells. */
  const look = async (stage: string) => {
    const marked: Record<string, string[]> = {};
    const tabs: Record<string, Cell[][]> = {};
    for (const [book, id] of Object.entries(books)) {
      marked[book] = [];
      for (const title of TABS) {
        if (!(await googleSheets.tabs(id)).some((t) => t.title === title))
          continue;
        const grid = await read(id, title);
        tabs[`${book} | ${title}`] = grid;
        const header = grid.findIndex((row) => row[0]?.text === "Date");
        for (const row of grid.slice(header + 1))
          row.forEach((cell, c) => {
            if (cell.yellow)
              marked[book].push(
                `${row[0].text} | ${grid[header][c].text} | ${cell.text}`,
              );
          });
      }
    }
    dump[stage] = tabs;
    return marked;
  };
  /** The text colours of the cells that say Booked in June. */
  const inks = async (spreadsheetId: string) => {
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?includeGridData=true&ranges=${encodeURIComponent(`'${TABS[0]}'`)}&fields=sheets.data.rowData.values(formattedValue,effectiveFormat.textFormat.foregroundColor)`,
      { headers: { authorization: `Bearer ${await getAccessToken()}` } },
    );
    const body = await res.json();
    const found = new Set<string>();
    for (const row of body.sheets[0].data[0].rowData)
      for (const v of row.values ?? []) {
        if (v.formattedValue !== "Booked") continue;
        const ink = v.effectiveFormat?.textFormat?.foregroundColor ?? {};
        const dark = [ink.red, ink.green, ink.blue].every((c) => !c || c < 0.1);
        found.add(dark ? "black" : JSON.stringify(ink));
      }
    return [...found];
  };
  const daysFromToday = async (date: string) =>
    (
      await w.db.q<{ n: number }>(
        `select ($1::date - public.today_ist())::int n`,
        [date],
      )
    )[0].n;
  const testTabs = async (id: string) =>
    (await googleSheets.tabs(id)).filter((t) => TABS.includes(t.title));

  beforeAll(async () => {
    process.loadEnvFile(".env.local");
    books = {
      owner: process.env.GOOGLE_OWNER_SHEET_ID!,
      availability: process.env.GOOGLE_AVAILABILITY_SHEET_ID!,
    };
    for (const id of Object.values(books)) {
      expect(await testTabs(id)).toEqual([]);
    }
    ours = true;
    w = await setupWorld();
    deps = {
      store: testStore(w),
      sheets: googleSheets,
      ownerSheetId: books.owner,
      availabilitySheetId: books.availability,
    };
  }, 120_000);

  afterAll(async () => {
    if (process.env.SHEETS_LIVE_DUMP)
      writeFileSync(process.env.SHEETS_LIVE_DUMP, JSON.stringify(dump));
    if (!ours) return;
    for (const id of Object.values(books)) {
      const tabs = await testTabs(id);
      if (tabs.length)
        await googleSheets.batchUpdate(
          id,
          tabs.map((t) => ({ deleteSheet: { sheetId: t.sheetId } })),
        );
      expect(await testTabs(id)).toEqual([]);
    }
  }, 120_000);

  it("SHL-01: a new booking, a booking over two months, then a cancellation", async () => {
    const first = await bookWithUnit(
      w,
      "TEST Asha Rao",
      await daysFromToday("2099-06-10"),
      2,
    );
    const before = await bookingState(w, first);
    expect(await syncBooking(deps, first)).toEqual({
      status: "synced",
      cellsWritten: 4,
    });
    expect(await bookingState(w, first)).toMatchObject({
      status: "synced",
      version: before.version,
      audits: before.audits,
    });
    expect(await look("1 fresh booking")).toEqual({
      owner: [
        "Couple Room 1 | 10 Jun | TEST Asha Rao",
        "Couple Room 1 | 11 Jun | TEST Asha Rao",
      ],
      availability: [
        "Couple Room 1 | 10 Jun | Booked",
        "Couple Room 1 | 11 Jun | Booked",
      ],
    });

    const long = await bookWithUnit(
      w,
      "TEST Vikram Shah",
      await daysFromToday("2099-06-29"),
      3,
    );
    expect((await syncBooking(deps, long)).status).toBe("synced");
    const both = await look("2 booking over two months");
    expect(both.owner.filter((m) => m.includes("Vikram"))).toEqual([
      "Couple Room 1 | 29 Jun | TEST Vikram Shah",
      "Couple Room 1 | 30 Jun | TEST Vikram Shah",
      "Couple Room 1 | 1 Jul | TEST Vikram Shah",
    ]);
    expect(both.availability).toHaveLength(5);

    await cancelBooking(w, first);
    expect((await syncBooking(deps, first)).status).toBe("synced");
    const after = await look("3 first booking cancelled");
    expect(after.owner.some((m) => m.includes("Asha"))).toBe(false);
    expect(after.owner).toHaveLength(3);
    expect(after.availability).toHaveLength(3);

    const dorm = await bookGlass(
      w,
      "TEST Dorm Guest",
      await daysFromToday("2099-06-10"),
    );
    expect((await syncBooking(deps, dorm)).status).toBe("synced");
    expect((await look("4 glass dormitory")).owner).toContain(
      "Unit 1 | 10 Jun | TEST Dorm Guest",
    );
  }, 180_000);

  it("SHL-02: an agent types a name, books nothing, and removes it", async () => {
    // Google allows 60 reads a minute, and the test above uses most of them
    await new Promise((resolve) => setTimeout(resolve, 65_000));
    const day = new Set([209906]);
    /** What an agent does by hand: types in the room's cell for 20 June. */
    const type = async (text: string, room = "Block 2") => {
      const grid = await googleSheets.values(books.owner, TABS[0]);
      const tab = (await testTabs(books.owner)).find(
        (t) => t.title === TABS[0],
      )!;
      const at = cellAt(grid, room, BLOCKS, "2099-06-20")!;
      await googleSheets.batchUpdate(books.owner, [
        {
          updateCells: {
            start: { sheetId: tab.sheetId, ...at },
            rows: [{ values: [{ userEnteredValue: { stringValue: text } }] }],
            fields: "userEnteredValue",
          },
        },
      ]);
    };
    const onThe20th = (marked: string[]) =>
      marked.filter((m) => m.startsWith("Block 2 | 20 Jun"));

    await type("TEST Kamal");
    expect(await refreshHolds(deps, day)).toBe(true);
    let marked = await look("5 agent typed a name");
    expect(onThe20th(marked.owner)).toEqual(["Block 2 | 20 Jun | TEST Kamal"]);
    expect(onThe20th(marked.availability)).toEqual([
      "Block 2 | 20 Jun | Booked",
    ]);
    expect(await inks(books.availability)).toEqual(["black"]);

    await type("");
    expect(await refreshHolds(deps, day)).toBe(true);
    marked = await look("6 agent removed it");
    expect(onThe20th(marked.owner)).toEqual([]);
    expect(onThe20th(marked.availability)).toEqual([]);

    // several agents at once, as when a name is pasted or dragged across rooms
    const rooms = ["Block 1", "Block 3", "Block 4", "Block 5"];
    for (const [i, room] of rooms.entries())
      await type(`TEST Agent ${i}`, room);
    expect(await refreshHolds(deps, day)).toBe(true);
    marked = await look("7 four names at once");
    const named = (lines: string[]) =>
      lines.filter((m) => m.includes("| 20 Jun |")).sort();
    expect(named(marked.owner)).toEqual(
      rooms.map((room, i) => `${room} | 20 Jun | TEST Agent ${i}`),
    );
    expect(named(marked.availability)).toEqual(
      rooms.map((room) => `${room} | 20 Jun | Booked`),
    );

    for (const room of rooms) await type("", room);
    expect(await refreshHolds(deps, day)).toBe(true);
    marked = await look("8 all four removed");
    expect(named(marked.owner)).toEqual([]);
    expect(named(marked.availability)).toEqual([]);
  }, 180_000);
});
