/** Agents hold a room by typing their name in the Owner spreadsheet (migration 42). AGH-.. */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { dateOffset, setupWorld, type World } from "./fixtures";
import { bookingState, cancelBooking } from "./sheets-support";

let w: World;
const unit: Record<string, { id: string; stay: number }> = {};
beforeAll(async () => {
  w = await setupWorld();
  for (const u of await w.db.q<{ id: string; l: string; s: number }>(
    `select id, unit_label l, stay_type_id s from public.accommodation_units`,
  ))
    unit[u.l] = { id: u.id, stay: u.s };
}, 120_000);

let day = 100;
const nextDay = () => (day += 7);
const date = (offset: number) => dateOffset(w.db, offset);

interface Cell {
  unit: string;
  day: string;
  name: string;
}
interface Applied {
  draw: { id: string; unit: string; category: string; day: string }[];
  clear: { id: string; unit: string; category: string; day: string }[];
}

const asServer = async <T>(sql: string, params: unknown[]) =>
  (
    await w.db.as({ role: "service_role" }, () => w.db.q<{ r: T }>(sql, params))
  )[0].r;

/** What the Owner sheet says for one day. */
const read = async (offset: number, cells: Omit<Cell, "day">[]) => {
  const d = await date(offset);
  return asServer<Applied>(
    `select public.apply_sheet_holds($1::date, $1::date, $2::jsonb) r`,
    [d, JSON.stringify(cells.map((c) => ({ ...c, day: d })))],
  );
};

const holds = async (offset: number) =>
  w.db.q<{ id: string; u: string; n: string; s: string }>(
    `select h.id, u.unit_label u, h.held_by n, h.status s
       from public.room_holds h join public.accommodation_units u on u.id = h.unit_id
      where h.day = $1 order by u.unit_label, h.created_at, h.status`,
    [await date(offset)],
  );
const activeHolds = async (offset: number) =>
  (await holds(offset))
    .filter((h) => h.s === "active")
    .map((h) => `${h.u}:${h.n}`);

const create = async (
  offset: number,
  extra: Record<string, unknown> = {},
  nights = 1,
) => {
  const [p] = await w.db.q<{ a: string; b: string; d: string }>(
    `select ((public.today_ist() + $1::int) + time '14:00') at time zone 'Asia/Kolkata' a,
            ((public.today_ist() + $1::int + $2::int) + time '11:00') at time zone 'Asia/Kolkata' b,
            (public.today_ist() + $1::int)::text d`,
    [offset, nights],
  );
  const payload = {
    resort_id: w.resorts.A.id,
    guest_name: "Real Guest",
    guest_mobile: "9000012345",
    check_in_at: p.a,
    check_out_at: p.b,
    pax: 2,
    co_category_id: w.cat.direct,
    stay_type_id: unit["Couple Room 1"].stay,
    pricing_method: "per_person_per_night",
    tariff_paise: 100_000,
    ...extra,
  };
  const plan = [
    { label: "Balance", due_date: p.d, amount_paise: 200_000 * nights },
  ];
  const [r] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q<{ r: { id: string } }>(
      `select public.create_booking_with_advance($1, $2, null, gen_random_uuid()) r`,
      [JSON.stringify(payload), JSON.stringify(plan)],
    ),
  );
  return r.r.id;
};

const rooms = async (id: string) =>
  (
    await w.db.q<{ l: string }>(
      `select u.unit_label l from public.booking_unit_allocations a
         join public.accommodation_units u on u.id = a.unit_id
        where a.booking_id = $1 and a.status = 'active' order by 1`,
      [id],
    )
  ).map((r) => r.l);

const synced = (id: string) =>
  w.db.q(
    `update public.bookings set sheets_sync_status = 'synced' where id = $1`,
    [id],
  );

describe("AGH: agent holds", () => {
  it("AGH-01: a typed name becomes a hold; a removed one is released and its cell is to be cleared once", async () => {
    const d = nextDay();
    const cell = { unit: "Couple Room 1", name: "  Kamal " };
    expect((await read(d, [cell])).draw).toMatchObject([
      { unit: "Couple Room 1", category: "Couple Room", day: await date(d) },
    ]);
    await read(d, [cell]);
    expect(await activeHolds(d)).toEqual(["Couple Room 1:Kamal"]);
    expect(await holds(d)).toHaveLength(1);

    const after = await read(d, []);
    expect(after.draw).toEqual([]);
    expect(after.clear).toMatchObject([{ unit: "Couple Room 1" }]);
    expect(await activeHolds(d)).toEqual([]);
    await asServer(`select public.mark_holds_painted($1::uuid[]) r`, [
      after.clear.map((c) => c.id),
    ]);
    expect((await read(d, [])).clear).toEqual([]);
  });

  it("AGH-02: another name replaces the hold without clearing the cell", async () => {
    const d = nextDay();
    await read(d, [{ unit: "Block 1", name: "Kamal" }]);
    const after = await read(d, [{ unit: "Block 1", name: "Ravi" }]);
    expect(after.clear).toEqual([]);
    expect(await activeHolds(d)).toEqual(["Block 1:Ravi"]);
  });

  it("AGH-03: a held room is not given out, chosen or automatic", async () => {
    const d = nextDay();
    await read(d, [{ unit: "Couple Room 1", name: "Kamal" }]);
    await expectDbError(
      create(d, { unit_id: unit["Couple Room 1"].id }),
      "UNIT_TAKEN",
    );
    expect(await rooms(await create(d))).toEqual(["Couple Room 2"]);
    await read(d, [
      { unit: "Couple Room 1", name: "Kamal" },
      { unit: "Couple Room 3", name: "Kamal" },
    ]);
    await expectDbError(create(d), "NO_UNIT_FREE");
  });

  it("AGH-04: a hold on any night of the stay blocks it", async () => {
    const d = nextDay();
    await read(d + 1, [{ unit: "Couple Room 1", name: "Kamal" }]);
    await expectDbError(
      create(d, { unit_id: unit["Couple Room 1"].id }, 2),
      "UNIT_TAKEN",
    );
    // leaving on the held day is fine
    await create(d, { unit_id: unit["Couple Room 1"].id }, 1);
  });

  it("AGH-05: a booking made for the agent takes the hold up", async () => {
    const d = nextDay();
    await read(d, [{ unit: "Couple Room 1", name: "Kamal" }]);
    const [hold] = await holds(d);
    // naming the hold does not unlock a different room
    await read(d, [
      { unit: "Couple Room 1", name: "Kamal" },
      { unit: "Couple Room 2", name: "Ravi" },
    ]);
    await expectDbError(
      create(d, { unit_id: unit["Couple Room 2"].id, hold_ids: [hold.id] }),
      "UNIT_TAKEN",
    );
    const id = await create(d, {
      unit_id: unit["Couple Room 1"].id,
      hold_ids: [hold.id],
    });
    expect(await rooms(id)).toEqual(["Couple Room 1"]);
    expect(await activeHolds(d)).toEqual(["Couple Room 2:Ravi"]);
    expect((await holds(d)).find((h) => h.id === hold.id)!.s).toBe("booked");
  });

  it("AGH-06: a name typed over a booking is not a hold, and the booking is to be written again", async () => {
    const d = nextDay();
    const id = await create(d, { unit_id: unit["Couple Room 1"].id });
    await synced(id);
    const before = await bookingState(w, id);
    await read(d, [{ unit: "Couple Room 1", name: "Real Guest" }]);
    expect((await bookingState(w, id)).status).toBe("synced");
    await read(d, [{ unit: "Couple Room 1", name: "Kamal" }]);
    expect(await activeHolds(d)).toEqual([]);
    expect(await bookingState(w, id)).toMatchObject({
      status: "pending",
      version: before.version,
    });
  });

  it("AGH-07: a cancelled guest's name still on the sheet is not taken for an agent", async () => {
    const d = nextDay();
    const id = await create(d, { unit_id: unit["Couple Room 1"].id });
    await cancelBooking(w, id);
    await read(d, [{ unit: "Couple Room 1", name: "Real Guest" }]);
    expect(await activeHolds(d)).toEqual([]);
    await synced(id);
    await read(d, [{ unit: "Couple Room 1", name: "Kamal" }]);
    expect(await activeHolds(d)).toEqual(["Couple Room 1:Kamal"]);
  });

  it("AGH-08: a booking's sheet write keeps the agent's name in a cell it once had", async () => {
    const d = nextDay();
    const id = await create(d, { unit_id: unit["Couple Room 1"].id });
    await cancelBooking(w, id);
    await synced(id);
    await read(d, [{ unit: "Couple Room 1", name: "Kamal" }]);
    const snap = await asServer<{
      occupied: { unit: string; guest_name: string }[];
    }>(`select public.sheets_sync_snapshot($1) r`, [id]);
    expect(snap.occupied).toMatchObject([
      { unit: "Couple Room 1", guest_name: "Kamal" },
    ]);
  });

  it("AGH-10: a guest's name erased from a written booking is noticed, once it has been written", async () => {
    const d = nextDay();
    const id = await create(d, { unit_id: unit["Couple Room 1"].id });
    await w.db.q(
      `update public.bookings set sheets_sync_status = 'failed', sheets_sync_attempts = 4 where id = $1`,
      [id],
    );
    // not written yet: an empty cell is expected, and its count of failures stays
    await read(d, []);
    expect(await bookingState(w, id)).toMatchObject({
      status: "failed",
      attempts: 4,
    });
    await synced(id);
    await read(d, []);
    expect((await bookingState(w, id)).status).toBe("pending");
  });

  it("AGH-09: staff can see holds but only the server can change them", async () => {
    const d = await date(nextDay());
    const as = { role: "authenticated" as const, uid: w.manager };
    await w.db.as(as, () => w.db.q(`select * from public.room_holds`));
    await expectDbError(
      w.db.as(as, () =>
        w.db.q(`select public.apply_sheet_holds($1, $1, '[]')`, [d]),
      ),
      "permission denied",
    );
    await expectDbError(
      w.db.as(as, () =>
        w.db.q(`update public.room_holds set status = 'released'`),
      ),
      "permission denied",
    );
  });
});
