/**
 * Retrying what is not yet in the spreadsheets (migration 40, runner.ts) and the order of the month tabs. SHB-..
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { setupWorld, type World } from "./fixtures";
import {
  bookingState,
  bookWithUnit,
  fakeSheets,
  testStore,
} from "./sheets-support";
import { MAX_FAILURES, RETRY_WITH_SAVE, runBacklog } from "@/lib/sheets/runner";
import { ensureMonthTab, type SyncDeps } from "@/lib/sheets/sync";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);
beforeEach(async () => {
  await w.db.q(
    `update public.bookings set sheets_sync_status = 'synced' where sheets_sync_status <> 'synced'`,
  );
});

function setup() {
  const fake = fakeSheets();
  const deps: SyncDeps = {
    store: testStore(w),
    sheets: fake.api,
    ownerSheetId: "owner",
    availabilitySheetId: "availability",
    pollMs: 5,
  };
  return { fake, deps };
}
let next = 10;
const book = (guest: string) => bookWithUnit(w, guest, (next += 5));
const failedTimes = (id: string, times: number) =>
  w.db.q(
    `update public.bookings set sheets_sync_status = 'failed', sheets_sync_attempts = $2 where id = $1`,
    [id, times],
  );
const afterSave = (first: string) => ({
  first,
  limit: RETRY_WITH_SAVE,
  maxFailures: MAX_FAILURES,
  budgetMs: 60_000,
});

describe("SHB: retries and tab order", () => {
  it("SHB-01: a save writes itself first and at most three older ones", async () => {
    const { deps } = setup();
    const older = [];
    for (let i = 0; i < 5; i++) older.push(await book(`Older ${i}`));
    const saved = await book("Saved now");
    const list = await deps.store.backlog(RETRY_WITH_SAVE, MAX_FAILURES, saved);
    expect(list.waiting).toBe(6);
    expect(list.ids).toEqual([saved, ...older.slice(0, 3)]);
    expect(await runBacklog(deps, afterSave(saved))).toEqual({
      synced: 4,
      failed: 0,
      pending: 0,
    });
    expect((await bookingState(w, older[4])).status).toBe("pending");
  });

  it("SHB-02: a saved booking that needs no writing is not written again", async () => {
    const { deps } = setup();
    const id = await book("Already there");
    await runBacklog(deps, afterSave(id));
    expect((await deps.store.backlog(3, 5, id)).ids).toEqual([]);
  });

  it("SHB-03: five failures and the app stops by itself; the button still tries", async () => {
    const { deps } = setup();
    const id = await book("Keeps failing");
    await failedTimes(id, MAX_FAILURES - 1);
    expect((await deps.store.backlog(3, MAX_FAILURES, null)).ids).toEqual([id]);
    await failedTimes(id, MAX_FAILURES);
    expect(await deps.store.backlog(3, MAX_FAILURES, null)).toEqual({
      waiting: 1,
      ids: [],
    });
    expect(
      await runBacklog(deps, {
        limit: 20,
        maxFailures: null,
        budgetMs: 60_000,
      }),
    ).toMatchObject({ synced: 1 });
  });

  it("SHB-07: with no cap (the daily job) one that failed many times is written, after the less tried", async () => {
    const { fake, deps } = setup();
    const often = await book("Failed often");
    const fresh = await book("Never tried");
    await failedTimes(often, MAX_FAILURES + 20);
    expect((await deps.store.backlog(100, null, null)).ids).toEqual([
      fresh,
      often,
    ]);
    expect(
      await runBacklog(deps, {
        limit: 100,
        maxFailures: null,
        budgetMs: 60_000,
      }),
    ).toMatchObject({ synced: 2 });
    expect((await bookingState(w, often)).status).toBe("synced");
    expect(fake.marked("owner").join()).toContain("Failed often");
  });

  it("SHB-04: Google being down fails them without throwing; a later run writes them", async () => {
    const { fake, deps } = setup();
    const id = await book("Outage");
    fake.state.failOn = "owner";
    expect(await runBacklog(deps, afterSave(id))).toMatchObject({ failed: 1 });
    fake.state.failOn = "";
    const other = await book("Next save");
    expect(await runBacklog(deps, afterSave(other))).toMatchObject({
      synced: 2,
    });
  });

  it("SHB-05: month tabs stay in date order whatever order they are made in", async () => {
    const { fake, deps } = setup();
    const units = await deps.store.units();
    await fake.api.batchUpdate("owner", [
      { addSheet: { properties: { sheetId: 1, title: "Sheet1" } } },
    ]);
    for (const [y, m] of [
      [2027, 3],
      [2027, 1],
      [2028, 1],
      [2027, 2],
      [2026, 12],
    ]) {
      await ensureMonthTab(fake.api, "owner", y, m, units);
    }
    expect(fake.tabsOf("owner").map((t) => t.title)).toEqual([
      "Sheet1",
      "December 2026",
      "January 2027",
      "February 2027",
      "March 2027",
      "January 2028",
    ]);
  });

  it("SHB-06: staff and visitors cannot list what is waiting", async () => {
    for (const who of [
      { role: "authenticated" as const, uid: w.manager },
      { role: "anon" as const },
    ]) {
      await expectDbError(
        w.db.as(who, () => w.db.q(`select public.sheets_sync_backlog(3)`)),
        "permission denied",
      );
    }
  });
});
