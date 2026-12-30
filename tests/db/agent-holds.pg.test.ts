/**
 * An agent's name and a staff save arriving at the same moment, on two real connections. Needs a real PostgreSQL
 * server (STATEADV_PG_URL); skipped otherwise. AHPAR-..
 */
import pg from "pg";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { bookingState } from "./sheets-support";

const REAL = Boolean(process.env.STATEADV_PG_URL);

let w: World;
let day = "";
let next = "";
let unit: { id: string; label: string; stay: number };

beforeAll(async () => {
  if (!REAL) return;
  w = await setupWorld();
  day = await dateOffset(w.db, 30);
  next = await dateOffset(w.db, 31);
  [unit] = await w.db.q<typeof unit>(
    `select id, unit_label label, stay_type_id stay from public.accommodation_units where unit_label = 'Couple Room 1'`,
  );
}, 120_000);

// every test starts with the room free
beforeEach(async () => {
  if (!REAL) return;
  await w.db.q(
    `update public.booking_unit_allocations set status = 'cancelled' where status = 'active'`,
  );
  await w.db.q(
    `update public.room_holds set status = 'released', ended_at = now() where status = 'active'`,
  );
  // cancelled cells count as cleared in the sheet
  await w.db.q(`select set_config('app.sheets_sync', 'on', false)`);
  await w.db.q(`update public.bookings set sheets_sync_status = 'synced'`);
});

async function connect(setup: string) {
  const c = new pg.Client({ connectionString: w.db.url });
  c.on("error", () => undefined);
  await c.connect();
  await c.query(setup);
  return c;
}
const staff = () =>
  connect(
    `select set_config('request.jwt.claim.sub', '${w.manager}', false); set role authenticated`,
  );
const server = () => connect(`set role service_role`);

const name = (c: pg.Client, who = "Kamal") =>
  c.query(`select public.apply_sheet_holds($1, $1, $2::jsonb)`, [
    day,
    JSON.stringify(who ? [{ unit: unit.label, day, name: who }] : []),
  ]);
const save = (c: pg.Client) =>
  c.query(
    `select public.create_booking_with_advance($1::jsonb, $2::jsonb, null, $3::uuid)`,
    [
      JSON.stringify({
        resort_id: w.resorts.A.id,
        guest_name: "Same Moment",
        guest_mobile: "9000012345",
        check_in_at: `${day}T14:00:00+05:30`,
        check_out_at: `${next}T11:00:00+05:30`,
        co_category_id: w.cat.direct,
        pricing_method: "per_person_per_night",
        stay_type_id: unit.stay,
        tariff_paise: 100_000,
        pax: 2,
        unit_id: unit.id,
      }),
      JSON.stringify([
        { label: "Balance", due_date: day, amount_paise: 200_000 },
      ]),
      uid(),
    ],
  );

const done = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: Error) => e.message,
  );

/** A runs and stays uncommitted; B runs and must be seen waiting on a lock; then A commits. */
async function overlapped(
  a: pg.Client,
  first: () => Promise<unknown>,
  b: pg.Client,
  second: () => Promise<unknown>,
) {
  const pid = (await b.query(`select pg_backend_pid() p`)).rows[0].p;
  await a.query("begin");
  const ra = await done(first());
  await b.query("begin");
  const pending = done(second());
  let waited = false;
  for (let i = 0; i < 100 && !waited; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const found = await w.db.q(
      `select 1 from pg_stat_activity where pid = $1 and wait_event_type = 'Lock'`,
      [pid],
    );
    waited = found.length > 0;
  }
  await a.query("commit");
  const rb = await pending;
  await b.query(rb ? "rollback" : "commit");
  await a.end();
  await b.end();
  return { ra, rb, waited };
}

const both = () =>
  w.db.q<{ booked: number; held: number }>(
    `select (select count(*)::int from public.booking_unit_allocations where unit_id = $1 and status = 'active') booked,
            (select count(*)::int from public.room_holds where unit_id = $1 and status = 'active') held`,
    [unit.id],
  );

describe.skipIf(!REAL)("AHPAR: a name and a save at the same moment", () => {
  it("AHPAR-01: the name a moment first: the save is refused", async () => {
    const a = await server();
    const b = await staff();
    const r = await overlapped(
      a,
      () => name(a),
      b,
      () => save(b),
    );
    expect(r.ra).toBe("");
    expect(r.waited).toBe(true);
    expect(r.rb).toContain("UNIT_TAKEN");
    expect(await both()).toEqual([{ booked: 0, held: 1 }]);
  });

  it("AHPAR-02: the save a moment first: the name takes no hold", async () => {
    const a = await staff();
    const b = await server();
    const r = await overlapped(
      a,
      () => save(a),
      b,
      () => name(b),
    );
    expect(r.ra).toBe("");
    expect(r.rb).toBe("");
    expect(r.waited).toBe(true);
    expect(await both()).toEqual([{ booked: 1, held: 0 }]);
  });

  it("AHPAR-03: a name typed over a booking while staff are editing that booking does not fail the edit", async () => {
    const first = await staff();
    const saved = await save(first);
    await first.end();
    const id = saved.rows[0].create_booking_with_advance.id as string;
    await w.db.q(`select set_config('app.sheets_sync', 'on', false)`);
    await w.db.q(
      `update public.bookings set sheets_sync_status = 'synced' where id = $1`,
      [id],
    );
    await w.db.q(`select set_config('app.sheets_sync', '', false)`);
    const { version } = await bookingState(w, id);
    const edit = await staff();
    const sheet = await server();
    try {
      // the edit holds the booking first, then asks for the rooms, as update_booking does
      await edit.query("begin");
      await edit.query("reset role");
      await edit.query(
        `select 1 from public.bookings where id = $1 for update`,
        [id],
      );
      await edit.query("set role authenticated");
      await sheet.query("begin");
      const typed = done(
        sheet.query(`select public.apply_sheet_holds($1, $1, $2::jsonb)`, [
          day,
          JSON.stringify([{ unit: unit.label, day, name: "Kamal" }]),
        ]),
      );
      await new Promise((r) => setTimeout(r, 300));
      const moved = done(
        edit.query(`select public.update_booking($1, $2, $3::jsonb)`, [
          id,
          version,
          JSON.stringify({
            check_in_at: `${await dateOffset(w.db, 33)}T14:00:00+05:30`,
            check_out_at: `${await dateOffset(w.db, 34)}T11:00:00+05:30`,
          }),
        ]),
      );
      const [rt, rm] = await Promise.all([
        typed.then(async (error) => {
          await sheet.query(error ? "rollback" : "commit");
          return error;
        }),
        moved.then(async (error) => {
          await edit.query(error ? "rollback" : "commit");
          return error;
        }),
      ]);
      expect({ typing: rt, edit: rm }).toEqual({ typing: "", edit: "" });
    } finally {
      await edit.end();
      await sheet.end();
    }
  });
});
