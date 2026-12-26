/**
 * Migration 39 with real, separate connections, as separate copies of the app would have. SHKPG-..
 * Needs a real PostgreSQL server (STATEADV_PG_URL); skipped otherwise.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupWorld, type World } from "./fixtures";
import { bookWithUnit, fakeSheets, storeOn } from "./sheets-support";
import { syncBooking, type SyncDeps } from "@/lib/sheets/sync";

const REAL = Boolean(process.env.STATEADV_PG_URL);
let w: World;
const clients: pg.Client[] = [];

/** One independent server connection, with its backend id. */
async function connect() {
  const c = new pg.Client({ connectionString: w.db.url });
  c.on("error", () => undefined);
  await c.connect();
  await c.query(`set role service_role`);
  clients.push(c);
  const one = async <T>(sql: string, params: unknown[] = []) =>
    (await c.query(sql, params)).rows[0].r as T;
  return {
    c,
    store: storeOn(one),
    pid: await one<number>(`select pg_backend_pid() r`),
  };
}

beforeAll(async () => {
  if (REAL) w = await setupWorld();
}, 120_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.end()));
});

describe.skipIf(!REAL)("SHKPG: turns across real connections", () => {
  it("SHKPG-01: a claim made while another is uncommitted waits for it, then is refused", async () => {
    const [a, b] = [await connect(), await connect()];
    const holder = randomUUID();
    await a.c.query("begin");
    expect(await a.store.claim(holder, 60)).toBe(true);
    const second = b.store.claim(randomUUID(), 60);
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const [row] = await w.db.q<{ wait_event_type: string | null }>(
        `select wait_event_type from pg_stat_activity where pid = $1`,
        [b.pid],
      );
      waiting = row.wait_event_type === "Lock";
      if (!waiting) await new Promise((r) => setTimeout(r, 50));
    }
    expect(waiting).toBe(true);
    await a.c.query("commit");
    expect(await second).toBe(false);
    await a.store.release(holder);
  });

  it("SHKPG-02: twenty claims at the same moment, exactly one wins, every round", async () => {
    const many = await Promise.all(Array.from({ length: 20 }, () => connect()));
    for (let round = 0; round < 10; round++) {
      const holders = many.map(() => randomUUID());
      const won = await Promise.all(
        many.map((m, i) => m.store.claim(holders[i], 60)),
      );
      expect(won.filter(Boolean)).toHaveLength(1);
      await many[0].store.release(holders[won.indexOf(true)]);
    }
  });

  it("SHKPG-03: eight syncs started together never write at the same time, and all finish", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      ids.push(await bookWithUnit(w, `Guest ${i}`, 10 + i * 3));
    }
    const fake = fakeSheets();
    let inside = 0;
    let most = 0;
    const results = await Promise.all(
      ids.map(async (id) => {
        const { store } = await connect();
        let writing = false;
        const deps: SyncDeps = {
          store: {
            ...store,
            release: async (holder) => {
              if (writing) inside--;
              writing = false;
              return store.release(holder);
            },
          },
          sheets: {
            ...fake.api,
            tabs: async (book) => {
              if (!writing) most = Math.max(most, ++inside);
              writing = true;
              await new Promise((r) => setTimeout(r, 20));
              return fake.api.tabs(book);
            },
          },
          ownerSheetId: "owner",
          availabilitySheetId: "availability",
          pollMs: 10,
        };
        return syncBooking(deps, id);
      }),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill("synced"));
    expect(most).toBe(1);
    expect(fake.marked("owner")).toHaveLength(8);
  }, 60_000);
});
