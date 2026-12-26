/**
 * Spreadsheet syncs take turns (migration 39). SHK-..
 * sheets-sync-lock.pg.test.ts repeats the part that needs several real connections.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { setupWorld, type World } from "./fixtures";
import {
  bookingState,
  bookWithUnit,
  cancelBooking,
  fakeSheets,
  testStore,
} from "./sheets-support";
import { syncBooking, type SyncDeps } from "@/lib/sheets/sync";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

function setup() {
  const fake = fakeSheets();
  const store = testStore(w);
  const deps: SyncDeps = {
    store,
    sheets: fake.api,
    ownerSheetId: "owner",
    availabilitySheetId: "availability",
    pollMs: 5,
  };
  return { fake, store, deps };
}
const holder = async () =>
  (
    await w.db.q<{ holder: string | null }>(
      `select holder from public.sheets_sync_lock`,
    )
  )[0].holder;
const runOut = () =>
  w.db.q(
    `update public.sheets_sync_lock set expires_at = now() - interval '1 second' where holder is not null`,
  );

describe("SHK: spreadsheet syncs take turns", () => {
  it("SHK-01: one holder at a time; only the holder can renew or release", async () => {
    const { store } = setup();
    const [a, b] = [randomUUID(), randomUUID()];
    expect(await store.claim(a, 60)).toBe(true);
    expect(await store.claim(b, 60)).toBe(false);
    expect(await store.renew(b, 60)).toBe(false);
    expect(await store.release(b)).toBe(false);
    expect(await store.renew(a, 60)).toBe(true);
    expect(await store.release(a)).toBe(true);
    expect(await store.claim(b, 60)).toBe(true);
    await store.release(b);
  });

  it("SHK-02: a turn that ran out can be taken, and the old holder cannot come back to it", async () => {
    const { store } = setup();
    const [a, b] = [randomUUID(), randomUUID()];
    await store.claim(a, 60);
    await runOut();
    expect(await store.claim(b, 60)).toBe(true);
    expect(await store.renew(a, 60)).toBe(false);
    await store.release(b);
    expect(await store.renew(a, 60)).toBe(false); // free now, but b has written since
  });

  it("SHK-03: a slow clearing sync no longer blanks the next guest: the second waits", async () => {
    const { fake, deps } = setup();
    const first = await bookWithUnit(w, "First", 10);
    await syncBooking(deps, first);
    await cancelBooking(w, first);
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const atWrite = new Promise<void>((r) => (reached = r));
    const slow: SyncDeps = {
      ...deps,
      sheets: {
        ...fake.api,
        batchUpdate: async (id, requests) => {
          reached();
          await held;
          await fake.api.batchUpdate(id, requests);
        },
      },
    };
    const late = syncBooking(slow, first);
    await atWrite;
    const second = await bookWithUnit(w, "Second", 10);
    let finished = false;
    const waiting = syncBooking(deps, second).then((r) => {
      finished = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(finished).toBe(false);
    release();
    expect((await late).status).toBe("synced");
    expect((await waiting).status).toBe("synced");
    expect(fake.marked("owner").map((m) => m.split(" | ")[2])).toEqual([
      "Second",
    ]);
    expect(await holder()).toBeNull();
  });

  it("SHK-04: one that cannot get a turn leaves the booking 'pending' and touches nothing", async () => {
    const { fake, store, deps } = setup();
    const id = await bookWithUnit(w, "Busy", 50);
    const other = randomUUID();
    await store.claim(other, 60);
    const before = await bookingState(w, id);
    expect(await syncBooking({ ...deps, waitMs: 30 }, id)).toMatchObject({
      status: "pending",
    });
    expect(fake.state.calls).toBe(0);
    expect(await bookingState(w, id)).toEqual(before);
    expect(await holder()).toBe(other);
    await store.release(other);
  });

  it("SHK-05: the turn is given up after a Google error", async () => {
    const { fake, deps } = setup();
    const id = await bookWithUnit(w, "Error", 90);
    fake.state.failOn = "owner";
    expect((await syncBooking(deps, id)).status).toBe("failed");
    expect(await holder()).toBeNull();
  });

  it("SHK-06: one that loses its turn part-way stops writing and leaves 'pending'", async () => {
    const { fake, store, deps } = setup();
    const id = await bookWithUnit(w, "Stalled", 130);
    const other = randomUUID();
    const written: string[] = [];
    const stalls: SyncDeps = {
      ...deps,
      sheets: {
        ...fake.api,
        batchUpdate: async (book, requests) => {
          written.push(book);
          await fake.api.batchUpdate(book, requests);
          await runOut();
          await store.claim(other, 60);
        },
      },
    };
    expect((await syncBooking(stalls, id)).status).toBe("pending");
    expect(written).toEqual(["owner"]);
    expect(await bookingState(w, id)).toMatchObject({
      status: "pending",
      attempts: 0,
    });
    expect(await holder()).toBe(other); // not released by the one that lost it
    await store.release(other);
  });

  it("SHK-07: staff and visitors cannot reach the turn, by function or table", async () => {
    for (const who of [
      { role: "authenticated" as const, uid: w.manager },
      { role: "anon" as const },
      { role: "service_role" as const },
    ]) {
      await expectDbError(
        w.db.as(who, () => w.db.q(`select * from public.sheets_sync_lock`)),
        "permission denied",
      );
      if (who.role === "service_role") continue;
      for (const sql of [
        `select public.claim_sheets_sync_lock(gen_random_uuid(), 60)`,
        `select public.renew_sheets_sync_lock(gen_random_uuid(), 60)`,
        `select public.release_sheets_sync_lock(gen_random_uuid())`,
      ]) {
        await expectDbError(
          w.db.as(who, () => w.db.q(sql)),
          "permission denied",
        );
      }
    }
  });
});
