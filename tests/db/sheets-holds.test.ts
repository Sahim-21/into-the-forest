/** Reading agent names from the Owner sheet, and colouring both sheets. SHH-.. */
import { beforeAll, describe, expect, it } from "vitest";
import { refreshHolds } from "@/lib/sheets/holds";
import { runBacklog } from "@/lib/sheets/runner";
import { ensureMonthTab, syncBooking, type SyncDeps } from "@/lib/sheets/sync";
import { dateLabel } from "@/lib/sheets/grid";
import { dateOffset, setupWorld, type World } from "./fixtures";
import {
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
  it("SHH-01: a typed name turns both cells yellow; only the Owner sheet has the name", async () => {
    const t = await setup(nextDay());
    t.type("Block 2", "Kamal");
    await t.refresh();
    expect(t.fake.marked("owner")).toEqual([`Block 2 | ${t.label} | Kamal`]);
    expect(t.fake.marked("availability")).toEqual([`Block 2 | ${t.label} | `]);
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
