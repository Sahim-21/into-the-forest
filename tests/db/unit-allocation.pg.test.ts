/**
 * migration 35 under CONCURRENCY: two or more real connections saving for the same unit at the same moment.
 * Needs a real PostgreSQL server (STATEADV_PG_URL), like concurrency.pg.test.ts; skipped otherwise. UPAR-..
 *
 * UPAR-01..03 are deterministic: session A saves inside an open transaction, session B saves while A is still
 * uncommitted, and the test reads pg_stat_activity to prove B is really waiting on A before A commits.
 */
import pg from "pg";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { buildPayload, emptyForm } from "@/lib/bookings/form";
import { linesBooking, planFromAdvance } from "@/lib/bookings/new-booking";

const REAL = Boolean(process.env.STATEADV_PG_URL);
const WOOD12 = "Wooden Cottage \u2013 12 Sharing";
const COUPLE = "Couple Room";

let w: World;
let today = "";
let inDate = "";
let outDate = "";
const stay: Record<string, number> = {};

beforeAll(async () => {
  if (!REAL) return;
  w = await setupWorld();
  today = await dateOffset(w.db, 0);
  inDate = await dateOffset(w.db, 10);
  outDate = await dateOffset(w.db, 12);
  for (const r of await w.db.q<{ id: number; name: string }>(
    `select id, name from public.stay_types`,
  ))
    stay[r.name] = r.id;
}, 120_000);

// every test starts with all units free
beforeEach(async () => {
  if (REAL)
    await w.db.q(
      `update public.booking_unit_allocations set status = 'cancelled' where status = 'active'`,
    );
});

/** The arguments of one save of `stays` (one line each) for resort A or B. */
function args(resort: "A" | "B", stays: string[] = [WOOD12]) {
  const values = {
    ...emptyForm(today),
    resortId: w.resorts[resort].id,
    guestName: "Sample Guest",
    guestMobile: "+91 98765 43210",
    checkInDate: inDate,
    checkOutDate: outDate,
    coCategoryId: String(w.cat.direct),
    pricingMethod: "per_person_per_night" as const,
    stayTypeId: String(stay[stays[0]]),
    tariff: "1000",
    pax: "2",
    plan: planFromAdvance(0, 400000 * stays.length, today, inDate),
  };
  let built;
  if (stays.length === 1) built = buildPayload(values, "create");
  else {
    const lines = linesBooking(
      values,
      stays.map((s) => ({
        tariff: "1000",
        stayTypeId: String(stay[s]),
        pax: "2",
      })),
    );
    if (!lines.ok) throw new Error(JSON.stringify(lines.errors));
    built = lines.booking;
  }
  return [JSON.stringify(built.payload), JSON.stringify(built.plan), uid()];
}

const SAVE = `select public.create_booking_with_advance($1::jsonb, $2::jsonb, null, $3::uuid) as r`;

/** One independent connection, signed in as a manager (like one browser request). */
async function connect() {
  const c = new pg.Client({ connectionString: w.db.url });
  c.on("error", () => undefined);
  await c.connect();
  await c.query(
    `select set_config('request.jwt.claim.sub', '${w.manager}', false); set role authenticated`,
  );
  return c;
}

type Outcome = { ok: true; id: string } | { ok: false; error: string };
const outcome = (p: Promise<pg.QueryResult>): Promise<Outcome> =>
  p.then(
    (r) => ({ ok: true as const, id: r.rows[0].r.id as string }),
    (e: Error) => ({ ok: false as const, error: e.message }),
  );

const unitsOf = async (id: string) =>
  (
    await w.db.q<{ label: string }>(
      `select u.unit_label label from public.booking_unit_allocations a
         join public.accommodation_units u on u.id = a.unit_id
        where a.booking_id = $1 and a.status = 'active' order by 1`,
      [id],
    )
  ).map((r) => r.label);

/** Active allocations of one unit that share a day: must always be none. */
const doubleBooked = () =>
  w.db.q(
    `select 1 from public.booking_unit_allocations a join public.booking_unit_allocations b
        on a.unit_id = b.unit_id and a.id < b.id and a.status = 'active' and b.status = 'active'
       and daterange(a.check_in_date, greatest(a.check_out_date, a.check_in_date + 1))
        && daterange(b.check_in_date, greatest(b.check_out_date, b.check_in_date + 1))`,
  );

/** Takes `n` units of Wooden 12 for the test days, one after the other. */
async function fill(n: number) {
  const c = await connect();
  for (let i = 0; i < n; i++) await c.query(SAVE, args("A"));
  await c.end();
}

/** A saves and stays uncommitted; B saves; B must be seen waiting on a lock; then A commits. */
async function overlapped(resortA: "A" | "B", resortB: "A" | "B") {
  const a = await connect();
  const b = await connect();
  try {
    const pidB = (await b.query(`select pg_backend_pid() p`)).rows[0].p;
    await a.query("begin");
    const ra = await outcome(a.query(SAVE, args(resortA)));
    await b.query("begin");
    const pending = outcome(b.query(SAVE, args(resortB)));
    let waiting: { wait_event: string; blockers: number } | undefined;
    for (let i = 0; i < 100 && !waiting; i++) {
      await new Promise((r) => setTimeout(r, 50));
      [waiting] = await w.db.q<{ wait_event: string; blockers: number }>(
        `select wait_event, cardinality(pg_blocking_pids(pid)) blockers from pg_stat_activity
          where pid = $1 and wait_event_type = 'Lock'`,
        [pidB],
      );
    }
    await a.query("commit");
    const rb = await pending;
    await b.query(rb.ok ? "commit" : "rollback");
    return { ra, rb, waiting };
  } finally {
    await a.end();
    await b.end();
  }
}

describe.skipIf(!REAL)("UPAR: units under parallel saves", () => {
  for (const [name, second] of [
    ["same resort", "A"],
    ["two resorts", "B"],
  ] as const) {
    it(`UPAR-01 (${name}): one unit left, the second save waits and is then refused cleanly`, async () => {
      await fill(4);
      const { ra, rb, waiting } = await overlapped("A", second);
      console.log(name, "B waited on:", waiting);
      expect(waiting?.blockers).toBe(1);
      expect(ra.ok && (await unitsOf(ra.id))).toEqual(["Block 5"]);
      expect(rb).toMatchObject({
        ok: false,
        error: expect.stringContaining("NO_UNIT_FREE"),
      });
      expect(await doubleBooked()).toEqual([]);
    });

    it(`UPAR-02 (${name}): two units left, the second save waits and then takes the next one`, async () => {
      await fill(3);
      const { ra, rb, waiting } = await overlapped("A", second);
      expect(waiting?.blockers).toBe(1);
      expect(ra.ok && (await unitsOf(ra.id))).toEqual(["Block 4"]);
      expect(rb.ok && (await unitsOf(rb.id))).toEqual(["Block 5"]);
      expect(await doubleBooked()).toEqual([]);
    });
  }

  it("UPAR-03: twelve saves at once across two resorts for five units: five succeed, seven are refused", async () => {
    for (let round = 0; round < 10; round++) {
      await w.db.q(
        `update public.booking_unit_allocations set status = 'cancelled' where status = 'active'`,
      );
      const clients = await Promise.all(Array.from({ length: 12 }, connect));
      const results = await Promise.all(
        clients.map((c, i) => outcome(c.query(SAVE, args(i % 2 ? "B" : "A")))),
      );
      for (const c of clients) await c.end();
      expect(results.filter((r) => r.ok)).toHaveLength(5);
      for (const r of results)
        if (!r.ok) expect(r.error).toContain("NO_UNIT_FREE");
      expect(await doubleBooked()).toEqual([]);
    }
  }, 300_000);

  it("UPAR-04: two-line bookings asking for the same stay types in opposite order never deadlock", async () => {
    for (let round = 0; round < 30; round++) {
      await w.db.q(
        `update public.booking_unit_allocations set status = 'cancelled' where status = 'active'`,
      );
      const [a, b] = await Promise.all([connect(), connect()]);
      const results = await Promise.all([
        outcome(a.query(SAVE, args("A", [WOOD12, COUPLE]))),
        outcome(b.query(SAVE, args("B", [COUPLE, WOOD12]))),
      ]);
      await a.end();
      await b.end();
      expect(results.map((r) => (r.ok ? "ok" : r.error))).toEqual(["ok", "ok"]);
      expect(await doubleBooked()).toEqual([]);
    }
  }, 300_000);
});
