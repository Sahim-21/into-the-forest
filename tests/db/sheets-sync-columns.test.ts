/**
 * Migration 36: tracking columns for a later spreadsheet copy. Nothing syncs yet. SYNC-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createBooking, dateOffset, setupWorld, type World } from "./fixtures";

let w: World;
let oldOpen: string;
let oldCancelled: string;

const state = async (id: string) =>
  (
    await w.db.q<{
      status: string;
      attempts: number;
      last: string | null;
      version: number;
    }>(
      `select sheets_sync_status status, sheets_sync_attempts attempts, last_synced_at::text last, version
         from public.bookings where id = $1`,
      [id],
    )
  )[0];

const cancel = (id: string, version: number) =>
  w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q(
      `select public.cancel_booking($1, $2, 'cancelled', null, 0, 'guest cancelled', null, null)`,
      [id, version],
    ),
  );

const snapshot = () =>
  w.db.q(
    `select id, version, updated_at::text, (select count(*)::int from public.audit_logs) audits from public.bookings order by id`,
  );

let before: unknown;

beforeAll(async () => {
  // two bookings exist BEFORE the columns do
  w = await setupWorld({ upTo: "20261111000035_allocate_units.sql" });
  oldOpen = (await createBooking(w)).id;
  oldCancelled = (await createBooking(w)).id;
  await cancel(oldCancelled, 1);
  before = await snapshot();
  await w.db.applyRest!();
}, 120_000);

describe("SYNC: sheet tracking columns (migration 36)", () => {
  it("SYNC-01: older bookings are 'synced' and never written, and the migration changed nothing else on them", async () => {
    expect(await snapshot()).toEqual(before);
    for (const id of [oldOpen, oldCancelled])
      expect(await state(id)).toMatchObject({
        status: "synced",
        attempts: 0,
        last: null,
      });
  });

  it("SYNC-02: a new booking starts 'pending'", async () => {
    const b = await createBooking(w);
    expect(await state(b.id)).toMatchObject({
      status: "pending",
      attempts: 0,
      last: null,
    });
  });

  it("SYNC-03: cancelling makes a synced or failed booking 'pending' again and keeps when it was last written", async () => {
    for (const was of ["synced", "failed"]) {
      const b = await createBooking(w);
      await w.db.q(
        `update public.bookings set sheets_sync_status = $2, sheets_sync_attempts = 3, last_synced_at = now() where id = $1`,
        [b.id, was],
      );
      const marked = await state(b.id);
      await cancel(b.id, marked.version);
      expect(await state(b.id)).toMatchObject({
        status: "pending",
        attempts: 0,
        last: marked.last,
      });
    }
  });

  it("SYNC-04: marking the copy written on a cancelled booking is allowed and is not reset", async () => {
    await w.db.q(
      `update public.bookings set sheets_sync_status = 'synced', sheets_sync_attempts = 1, last_synced_at = now() where id = $1`,
      [oldCancelled],
    );
    expect(await state(oldCancelled)).toMatchObject({
      status: "synced",
      attempts: 1,
    });
  });

  it("SYNC-05: only the three statuses, and no negative attempts", async () => {
    await expect(
      w.db.q(
        `update public.bookings set sheets_sync_status = 'done' where id = $1`,
        [oldOpen],
      ),
    ).rejects.toThrow(/bookings_sheets_sync_status/);
    await expect(
      w.db.q(
        `update public.bookings set sheets_sync_attempts = -1 where id = $1`,
        [oldOpen],
      ),
    ).rejects.toThrow(/bookings_sheets_sync_attempts/);
  });

  /** The real edit function. */
  const edit = async (id: string, payload: object) => {
    const { version } = await state(id);
    await w.db.as({ role: "authenticated", uid: w.manager }, () =>
      w.db.q(`select public.update_booking($1, $2, $3::jsonb)`, [
        id,
        version,
        JSON.stringify(payload),
      ]),
    );
  };
  const markSynced = (id: string) =>
    w.db.q(
      `update public.bookings set sheets_sync_status = 'synced', sheets_sync_attempts = 2, last_synced_at = now() where id = $1`,
      [id],
    );
  const PENDING = { status: "pending", attempts: 0 };
  const UNTOUCHED = { status: "synced", attempts: 2 };

  it("SYNC-07: editing the days of a booking with a unit makes it 'pending', and the unit moves", async () => {
    const b = await createBooking(w, { checkInOffset: 40 });
    await w.db.q(`select public.allocate_booking_units($1)`, [b.id]);
    await markSynced(b.id);
    await edit(b.id, {
      check_in_at: `${await dateOffset(w.db, 50)}T14:00:00+05:30`,
      check_out_at: `${await dateOffset(w.db, 51)}T11:00:00+05:30`,
    });
    expect(await state(b.id)).toMatchObject(PENDING);
    const [a] = await w.db.q<{ d: string }>(
      `select check_in_date::text d from public.booking_unit_allocations where booking_id = $1 and status = 'active'`,
      [b.id],
    );
    expect(a.d).toBe(await dateOffset(w.db, 50));
  });

  it("SYNC-08: changing the guest on a booking makes it 'pending'", async () => {
    const b = await createBooking(w);
    await markSynced(b.id);
    const [{ id }] = await w.db.as(
      { role: "authenticated", uid: w.manager },
      () =>
        w.db.q<{ id: string }>(
          `select public.upsert_guest(null, 'Another Guest', '+91 90000 11111') id`,
        ),
    );
    await edit(b.id, { guest_id: id });
    expect(await state(b.id)).toMatchObject(PENDING);
  });

  it("SYNC-09: a change of the name or mobile alone on the booking makes it 'pending'", async () => {
    for (const set of [
      "guest_name = 'New Name'",
      "guest_mobile = '9000022222'",
    ]) {
      const b = await createBooking(w);
      await markSynced(b.id);
      await w.db.q(`update public.bookings set ${set} where id = $1`, [b.id]);
      expect(await state(b.id)).toMatchObject(PENDING);
    }
  });

  it("SYNC-10: an edit of remarks only, or of the guest's own record, leaves it 'synced'", async () => {
    const b = await createBooking(w);
    await markSynced(b.id);
    await edit(b.id, { remarks: "late arrival" });
    expect(await state(b.id)).toMatchObject(UNTOUCHED);
    await w.db.as({ role: "authenticated", uid: w.manager }, () =>
      w.db.q(`select public.upsert_guest($1, 'Renamed Guest', '9876500000')`, [
        w.guestId,
      ]),
    );
    expect(await state(b.id)).toMatchObject(UNTOUCHED);
  });

  // a fact the sync step must deal with: see the report
  it("SYNC-06: writing these columns today still counts as a change to the booking (version goes up)", async () => {
    const was = await state(oldOpen);
    await w.db.q(
      `update public.bookings set sheets_sync_attempts = 1 where id = $1`,
      [oldOpen],
    );
    expect((await state(oldOpen)).version).toBe(was.version + 1);
  });
});
