/** Reading agent names from the Owner sheet, and colouring both sheets. SHH-.. */
import { beforeAll, describe, expect, it } from "vitest";
import { refreshHolds, refreshHoldsPatiently } from "@/lib/sheets/holds";
import { runBacklog } from "@/lib/sheets/runner";
import { ensureMonthTab, syncBooking, type SyncDeps } from "@/lib/sheets/sync";
import { dateLabel } from "@/lib/sheets/grid";
import { dateOffset, setupWorld, type World } from "./fixtures";
import {
  bookingState,
  bookWithUnit,
  cancelBooking,
  fakeSheets,
  testStore,
} from "./sheets-support";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

let offset = 100;
const nextDay = () => (offset += 40);

async function setup(day: number) {
  const fake = fakeSheets();
  const deps: SyncDeps = {
    store: testStore(w),
    sheets: fake.api,
    ownerSheetId: "owner",
    availabilitySheetId: "availability",
    pollMs: 5,
  };
  const iso = await dateOffset(w.db, day);
  const [year, month] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
  await ensureMonthTab(
    fake.api,
    "owner",
    year,
    month,
    await deps.store.units(),
  );
  const tab = fake.tabsOf("owner")[0];
  const find = (text: string) =>
    [...tab.cells]
      .find(([, c]) => c.text === text)![0]
      .split(",")
      .map(Number);
  /** What an agent does: types in the room's cell of that day. */
  const type = (room: string, text: string) => {
    const at = `${find(room)[0]},${find(dateLabel(iso))[1]}`;
    tab.cells.set(at, { yellow: tab.cells.get(at)?.yellow ?? false, text });
  };
  const refresh = () => refreshHolds(deps);
  return { fake, deps, iso, type, refresh, label: dateLabel(iso) };
}

describe("SHH: agent holds through the sheets", () => {
  it("SHH-01: a typed name turns both cells yellow; only the Owner sheet has the name, the other says Booked", async () => {
    const t = await setup(nextDay());
    t.type("Block 2", "Kamal");
    await t.refresh();
    expect(t.fake.marked("owner")).toEqual([`Block 2 | ${t.label} | Kamal`]);
    expect(t.fake.marked("availability")).toEqual([
      `Block 2 | ${t.label} | Booked`,
    ]);
  });

  it("SHH-02: removing the name turns both white again", async () => {
    const t = await setup(nextDay());
    t.type("Block 2", "Kamal");
    await t.refresh();
    t.type("Block 2", "");
    await t.refresh();
    expect(t.fake.marked("owner")).toEqual([]);
    expect(t.fake.marked("availability")).toEqual([]);
  });

  it("SHH-03: a guest's name typed over or erased is put back", async () => {
    const day = nextDay();
    const id = await bookWithUnit(w, "Real Guest", day);
    const t = await setup(day);
    await syncBooking(t.deps, id);
    const [room] = t.fake.marked("owner")[0].split(" | ");
    for (const typed of ["Kamal", ""]) {
      t.type(room, typed);
      await t.refresh();
      await runBacklog(t.deps, {
        limit: 10,
        maxFailures: null,
        budgetMs: 10_000,
      });
      expect(t.fake.marked("owner")).toEqual([
        `${room} | ${t.label} | Real Guest`,
      ]);
    }
  });

  it("SHH-04: a booking's write reads the sheet first and keeps an agent's name", async () => {
    const day = nextDay();
    const id = await bookWithUnit(w, "Gone Guest", day);
    const t = await setup(day);
    await syncBooking(t.deps, id);
    const [room] = t.fake.marked("owner")[0].split(" | ");
    await cancelBooking(w, id);
    await syncBooking(t.deps, id);
    t.type(room, "Kamal");
    // the booking is written again, for any reason, before anyone has read the sheet
    await syncBooking(t.deps, id);
    expect(t.fake.marked("owner")).toEqual([`${room} | ${t.label} | Kamal`]);
  });

  it("SHH-06: a look that finds nothing new makes two reads and writes nothing", async () => {
    const t = await setup(nextDay());
    t.type("Block 4", "Kamal");
    await t.refresh();
    t.fake.state.calls = 0;
    await t.refresh();
    // the tab list and the month's cells
    expect(t.fake.state.calls).toBe(2);
  });

  it("SHH-07: the turn is kept before each call to Google, so a slow read cannot overlap a write", async () => {
    const t = await setup(nextDay());
    t.type("Block 5", "Kamal");
    let renewals = 0;
    t.fake.state.calls = 0;
    await refreshHolds({
      ...t.deps,
      store: {
        ...t.deps.store,
        renew: (holder, seconds) => {
          renewals++;
          return t.deps.store.renew(holder, seconds);
        },
      },
    });
    expect(renewals).toBe(t.fake.state.calls);
  });

  it("SHH-08: when Google refuses the first read, the name is still picked up a moment later", async () => {
    const t = await setup(nextDay());
    t.type("Block 2", "Kamal");
    let refusals = 1;
    const sheets = {
      ...t.fake.api,
      async values(id: string, title: string) {
        if (refusals-- > 0) throw new Error("Sheets API error 429: Quota");
        return t.fake.api.values(id, title);
      },
    };
    const read = await refreshHoldsPatiently(
      { ...t.deps, sheets },
      undefined,
      [5, 5],
    );
    expect(read).toBe(true);
    expect(t.fake.marked("availability")).toEqual([
      `Block 2 | ${t.label} | Booked`,
    ]);
  });

  it("SHH-09: a room's row or a date going missing from the sheet does not free the room", async () => {
    const day = nextDay();
    const t = await setup(day);
    t.type("Block 2", "Kamal");
    await t.refresh();
    const tab = t.fake.tabsOf("owner")[0];
    const whole = new Map(tab.cells);
    const active = () =>
      w.db.q(
        `select 1 from public.room_holds where day = $1 and status = 'active'`,
        [t.iso],
      );
    const without = (part: "row" | "column") => {
      const [row, column] = [...whole]
        .find(([, c]) => c.text === "Kamal")![0]
        .split(",");
      return new Map(
        [...whole].filter(
          ([key]) =>
            key.split(",")[part === "row" ? 0 : 1] !==
            (part === "row" ? row : column),
        ),
      );
    };
    for (const part of ["row", "column"] as const) {
      tab.cells = without(part);
      await t.refresh();
      expect(await active(), `${part} deleted`).toHaveLength(1);
    }
  });

  it("SHH-10: a very long guest name is not written again on every look", async () => {
    const day = nextDay();
    const id = await bookWithUnit(w, "A".repeat(100), day);
    const t = await setup(day);
    await syncBooking(t.deps, id);
    await t.refresh();
    expect((await bookingState(w, id)).status).toBe("synced");
  });

  it("SHH-11: a second tab for a month under another name is left alone", async () => {
    const t = await setup(nextDay());
    t.type("Block 2", "Kamal");
    await t.refresh();
    const [real] = t.fake.tabsOf("owner");
    // an old copy: the same table, without the name
    const cells = new Map(
      [...real.cells].map(([key, cell]) => [
        key,
        cell.text === "Kamal" ? { text: "", yellow: false } : cell,
      ]),
    );
    t.fake
      .tabsOf("owner")
      .push({ sheetId: 1, title: `${real.title} old`, cells });
    await t.refresh();
    expect(t.fake.marked("availability")).toEqual([
      `Block 2 | ${t.label} | Booked`,
    ]);
  });

  it("SHH-05: with the turn taken elsewhere nothing is read", async () => {
    const t = await setup(nextDay());
    t.type("Block 3", "Kamal");
    const holder = "00000000-0000-4000-8000-000000000001";
    await t.deps.store.claim(holder, 60);
    expect(await refreshHolds({ ...t.deps, waitMs: 20 })).toBe(false);
    await t.deps.store.release(holder);
    expect(t.fake.marked("availability")).toEqual([]);
  });
});
