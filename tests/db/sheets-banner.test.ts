/** The booking-confirmation banner and the "Date" corner label on month tabs. SHN-.. */
import { beforeAll, describe, expect, it } from "vitest";
import { setupWorld, type World } from "./fixtures";
import { bookWithUnit, fakeSheets, testStore } from "./sheets-support";
import {
  addBannerRequests,
  BANNER_ROWS,
  BANNER_TEXT,
  monthTabRequests,
  type Unit,
} from "@/lib/sheets/grid";
import { ensureMonthTab, syncBooking, type SyncDeps } from "@/lib/sheets/sync";

// dark black, set on purpose so that a phone does not choose the colour
const BLACK = '{"rgbColor":{"red":0.01,"green":0.01,"blue":0.01}}';

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

const units: Unit[] = [{ label: "Couple Room 1", category: "Couple Room" }];
const column = async (fake: ReturnType<typeof fakeSheets>, title: string) =>
  (await fake.api.values("owner", title)).map((r) => r[0] ?? "");

/** A tab as it was made before the banner. */
const oldTab = async (fake: ReturnType<typeof fakeSheets>) => {
  await ensureMonthTab(fake.api, "owner", 2027, 1, units);
  const tab = fake.tabsOf("owner")[0];
  const old = new Map<string, { text: string; yellow: boolean }>();
  for (const [key, cell] of tab.cells) {
    const [r, c] = key.split(",").map(Number);
    if (r >= BANNER_ROWS)
      old.set(`${r - BANNER_ROWS},${c}`, {
        ...cell,
        text: cell.text === "Date" ? "Unit" : cell.text,
      });
  }
  old.set("2,5", { text: "Real Guest", yellow: true });
  tab.cells = old;
  return tab;
};

describe("SHN: banner and Date label", () => {
  it("SHN-01: a new tab has the banner, then the Date row, then the units", async () => {
    const fake = fakeSheets();
    await ensureMonthTab(fake.api, "owner", 2027, 1, units);
    expect(BANNER_TEXT).toBe("For booking confirmation, Call 9686087040");
    expect(BANNER_ROWS).toBe(3);
    expect(await column(fake, "January 2027")).toEqual([
      BANNER_TEXT,
      "",
      "",
      "Date",
      "Couple Room",
      "Couple Room 1",
    ]);
    const grid = await fake.api.values("owner", "January 2027");
    expect(grid[3][1]).toBe("1 Jan");
  });

  it("SHN-02: the banner is bold on yellow, kept on screen with the dates, and colours nothing else", () => {
    const requests = JSON.stringify(monthTabRequests(2027, 1, units));
    expect(requests).toContain('"frozenRowCount":4');
    expect(requests).toContain('"bold":true');
    // one small line across the whole tab: no column is frozen, which a merge could not cross
    expect(requests).toContain('"frozenColumnCount":0');
    expect(requests).not.toContain('"frozenColumnCount":1');
    expect(requests).toContain('"startColumnIndex":0,"endColumnIndex":32');
    expect(requests).toContain('"fontSize":10');
    expect(requests).toContain(`"foregroundColorStyle":${BLACK}`);
    expect(requests.match(/"red":1,"green":1,"blue":0/g)).toHaveLength(
      BANNER_ROWS * 32,
    );
  });

  it("SHN-03: a booking is written in the right cell below the banner", async () => {
    const id = await bookWithUnit(w, "Banner Guest", 40);
    const fake = fakeSheets();
    const deps: SyncDeps = {
      store: testStore(w),
      sheets: fake.api,
      ownerSheetId: "owner",
      availabilitySheetId: "availability",
      pollMs: 5,
    };
    expect(await syncBooking(deps, id)).toMatchObject({ status: "synced" });
    expect(fake.marked("owner")).toHaveLength(1);
    expect(fake.marked("owner")[0]).toContain("Banner Guest");
    const [tab] = fake.tabsOf("owner");
    const rows = [...tab.cells]
      .filter(([, c]) => c.text === "Banner Guest")
      .map(([key]) => Number(key.split(",")[0]));
    expect(rows[0]).toBeGreaterThan(BANNER_ROWS);
  });

  it("SHN-07: a booked cell has black text on its yellow", async () => {
    const id = await bookWithUnit(w, "Black Text", 120);
    const fake = fakeSheets();
    const sent: string[] = [];
    const deps: SyncDeps = {
      store: testStore(w),
      sheets: {
        ...fake.api,
        batchUpdate: async (book, requests) => {
          sent.push(JSON.stringify(requests));
          await fake.api.batchUpdate(book, requests);
        },
      },
      ownerSheetId: "owner",
      availabilitySheetId: "availability",
      pollMs: 5,
    };
    await syncBooking(deps, id);
    const cell = sent.find((r) => r.includes("Black Text"))!;
    expect(cell).toContain(`"foregroundColorStyle":${BLACK}`);
    expect(cell).toContain("userEnteredFormat.textFormat.foregroundColorStyle");
  });

  it("SHN-04: adding the banner to an older tab moves everything down unchanged and renames only the corner", async () => {
    const fake = fakeSheets();
    const tab = await oldTab(fake);
    const before = await fake.api.values("owner", "January 2027");
    await fake.api.batchUpdate("owner", addBannerRequests(tab.sheetId, before));
    const after = await fake.api.values("owner", "January 2027");
    expect(after[0][0]).toBe(BANNER_TEXT);
    expect(after[3][0]).toBe("Date");
    expect(after[3].slice(1)).toEqual(before[0].slice(1));
    expect(after.slice(4)).toEqual(before.slice(1));
    expect(tab.cells.get(`${2 + BANNER_ROWS},5`)).toEqual({
      text: "Real Guest",
      yellow: true,
    });
    expect(addBannerRequests(tab.sheetId, after)).toEqual([]);
  });

  it("SHN-06: a tab whose corner was already renamed by hand still gets the banner", async () => {
    const fake = fakeSheets();
    const tab = await oldTab(fake);
    tab.cells.set("0,0", { text: "Date", yellow: false });
    const before = await fake.api.values("owner", "January 2027");
    await fake.api.batchUpdate("owner", addBannerRequests(tab.sheetId, before));
    const after = await fake.api.values("owner", "January 2027");
    expect(after[0][0]).toBe(BANNER_TEXT);
    expect(after.slice(3)).toEqual(before);
  });

  it("SHN-05: an older tab without the banner is still written to", async () => {
    const id = await bookWithUnit(w, "Old Layout Guest", 80);
    const fake = fakeSheets();
    const deps: SyncDeps = {
      store: testStore(w),
      sheets: fake.api,
      ownerSheetId: "owner",
      availabilitySheetId: "availability",
      pollMs: 5,
    };
    await syncBooking(deps, id);
    for (const book of ["owner", "availability"])
      for (const tab of fake.tabsOf(book)) {
        const old = new Map(tab.cells);
        tab.cells = new Map();
        for (const [key, cell] of old) {
          const [r, c] = key.split(",").map(Number);
          if (r >= BANNER_ROWS)
            tab.cells.set(`${r - BANNER_ROWS},${c}`, {
              yellow: r > BANNER_ROWS && c > 0 ? false : cell.yellow,
              text: r > BANNER_ROWS && c > 0 ? "" : cell.text,
            });
        }
        tab.cells.set("0,0", { text: "Unit", yellow: false });
      }
    expect(await syncBooking(deps, id)).toMatchObject({ status: "synced" });
    expect(fake.marked("owner").join()).toContain("Old Layout Guest");
  });
});
