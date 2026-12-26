/**
 * Migration 36: tracking columns for a later spreadsheet copy. Nothing syncs yet. SYNC-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createBooking, setupWorld, type World } from "./fixtures";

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
