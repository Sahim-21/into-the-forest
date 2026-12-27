/** Staff choose the room (migration 41). CHU-.. */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { setupWorld, type World } from "./fixtures";
import { bookingState } from "./sheets-support";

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

const payload = async (offset: number, extra: Record<string, unknown>) => {
  const [d] = await w.db.q<{ a: string; b: string }>(
    `select ((public.today_ist() + $1::int) + time '14:00') at time zone 'Asia/Kolkata' a,
            ((public.today_ist() + $1::int + 1) + time '11:00') at time zone 'Asia/Kolkata' b`,
    [offset],
  );
  return {
    resort_id: w.resorts.A.id,
    guest_name: "Room Chooser",
    guest_mobile: "9000012345",
    check_in_at: d.a,
    check_out_at: d.b,
    pax: 2,
    co_category_id: w.cat.direct,
    stay_type_id: unit["Couple Room 1"].stay,
    pricing_method: "per_person_per_night",
    tariff_paise: 100_000,
    ...extra,
  };
};

const create = async (offset: number, extra: Record<string, unknown> = {}) => {
  const p = await payload(offset, extra);
  const total =
    "tariffs" in extra
      ? (extra.tariffs as { pax: number; tariff_paise: number }[]).reduce(
          (n, t) => n + t.pax * t.tariff_paise,
          0,
        )
      : 200_000;
  const plan = [
    { label: "Balance", due_date: p.check_in_at, amount_paise: total },
  ];
  plan[0].due_date = (
    await w.db.q<{ d: string }>(
      `select (public.today_ist() + $1::int)::text d`,
      [offset],
    )
  )[0].d;
  const [r] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q<{ r: { id: string } }>(
      `select public.create_booking_with_advance($1, $2, null, gen_random_uuid()) r`,
      [JSON.stringify(p), JSON.stringify(plan)],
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

const edit = async (id: string, room: string | null, extra = {}) => {
  const { version } = await bookingState(w, id);
  return w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q(`select public.update_booking_with_unit($1, $2, $3, $4)`, [
      id,
      version,
      JSON.stringify(extra),
      room && unit[room].id,
    ]),
  );
};

describe("CHU: staff choose the room", () => {
  it("CHU-01: the chosen room is given; without a choice the first free one, as before", async () => {
    const d = nextDay();
    const chosen = await create(d, { unit_id: unit["Couple Room 3"].id });
    expect(await rooms(chosen)).toEqual(["Couple Room 3"]);
    expect(await rooms(await create(d))).toEqual(["Couple Room 1"]);
  });

  it("CHU-02: a taken room refuses the whole save", async () => {
    const d = nextDay();
    await create(d, { unit_id: unit["Couple Room 2"].id });
    const count = async () =>
      (
        await w.db.q<{ n: number }>(
          `select count(*)::int n from public.bookings`,
        )
      )[0].n;
    const before = await count();
    await expectDbError(
      create(d, { unit_id: unit["Couple Room 2"].id }),
      "UNIT_TAKEN",
    );
    expect(await count()).toBe(before);
  });

  it("CHU-03: a room of another stay type is refused", async () => {
    await expectDbError(
      create(nextDay(), { unit_id: unit["Block 1"].id }),
      "INVALID_INPUT",
    );
  });

  it("CHU-04: several tariff lines take their own rooms; an automatic line leaves the chosen one alone", async () => {
    const line = (stay: number, room?: string) => ({
      stay_type_id: stay,
      tariff_paise: 100_000,
      pax: 2,
      ...(room && { unit_id: unit[room].id }),
    });
    const couple = unit["Couple Room 1"].stay;
    const id = await create(nextDay(), {
      tariffs: [line(couple), line(couple, "Couple Room 1")],
    });
    expect(await rooms(id)).toEqual(["Couple Room 1", "Couple Room 2"]);
    await expectDbError(
      create(nextDay(), {
        tariffs: [line(couple, "Couple Room 3"), line(couple, "Couple Room 3")],
      }),
      "UNIT_TAKEN",
    );
  });

  it("CHU-05: a move changes the room and marks the sheets behind, keeping the old one as cancelled", async () => {
    const id = await create(nextDay());
    await w.db.q(
      `update public.bookings set sheets_sync_status = 'synced', sheets_sync_attempts = 3 where id = $1`,
      [id],
    );
    await edit(id, "Couple Room 2");
    expect(await rooms(id)).toEqual(["Couple Room 2"]);
    expect(await bookingState(w, id)).toMatchObject({
      status: "pending",
      attempts: 0,
    });
    const [old] = await w.db.q<{ n: number }>(
      `select count(*)::int n from public.booking_unit_allocations where booking_id = $1 and status = 'cancelled'`,
      [id],
    );
    expect(old.n).toBe(1);
  });

  it("CHU-06: moving to a taken room changes nothing; keeping the same room is not a move", async () => {
    const d = nextDay();
    await create(d, { unit_id: unit["Couple Room 2"].id });
    const id = await create(d);
    const before = await bookingState(w, id);
    await expectDbError(
      edit(id, "Couple Room 2", { remarks: "move me" }),
      "UNIT_TAKEN",
    );
    expect(await rooms(id)).toEqual(["Couple Room 1"]);
    expect((await bookingState(w, id)).version).toBe(before.version);
    await edit(id, "Couple Room 1", { remarks: "stay" });
    expect(await rooms(id)).toEqual(["Couple Room 1"]);
  });
});
