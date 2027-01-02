/**
 * A busy month of agents and staff using the sheets together, at random but repeatable. After every action both
 * sheets and the app are compared with what should be true. SIM-..
 * More months: SIM_SEEDS=1,2,3,4,5,6 npx vitest run tests/db/holds-month
 */
import { beforeAll, describe, expect, it } from "vitest";
import { cellAt, occupiedDays, tabTitle } from "@/lib/sheets/grid";
import { monthNumber, refreshHolds } from "@/lib/sheets/holds";
import { runBacklog, MAX_FAILURES, RETRY_WITH_SAVE } from "@/lib/sheets/runner";
import { ensureMonthTab, type SyncDeps } from "@/lib/sheets/sync";
import { setupWorld, type World } from "./fixtures";
import {
  bookingState,
  cancelBooking,
  fakeSheets,
  moveBooking,
  testStore,
} from "./sheets-support";

const SEEDS = (process.env.SIM_SEEDS ?? "1,2").split(",").map(Number);
const STEPS = Number(process.env.SIM_STEPS ?? 220);
const AGENTS = ["Kamal", "Ravi", "Suresh", "Imran"];

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DAY = 86_400_000;
const plus = (day: string, n: number) =>
  new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

async function month(seed: number, index: number) {
  const next = random(seed);
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(next() * list.length)];
  const [{ first, after, today }] = await w.db.q<{
    first: string;
    after: string;
    today: string;
  }>(
    `select (date_trunc('month', public.today_ist()) + make_interval(months => $1))::date::text "first",
            (date_trunc('month', public.today_ist()) + make_interval(months => $1 + 2))::date::text "after",
            public.today_ist()::text "today"`,
    [2 + index * 2],
  );
  const offset = (day: string) => (Date.parse(day) - Date.parse(today)) / DAY;
  const fake = fakeSheets();
  const deps: SyncDeps = {
    store: testStore(w),
    sheets: fake.api,
    ownerSheetId: "owner",
    availabilitySheetId: "availability",
    pollMs: 5,
  };
  const units = await w.db.q<{
    id: string;
    label: string;
    stay: number;
    category: string;
  }>(
    `select u.id, u.unit_label label, u.stay_type_id stay, s.name category
       from public.accommodation_units u join public.stay_types s on s.id = u.stay_type_id
      where u.active order by u.unit_label`,
  );

  // both month tabs in both spreadsheets, and where each room-day is
  const days: string[] = [];
  for (let d = first; d < after; d = plus(d, 1)) days.push(d);
  const at = new Map<string, { title: string; cell: string }>();
  for (const start of [
    first,
    days.find((d) => d.slice(0, 7) !== first.slice(0, 7))!,
  ]) {
    const [year, number] = [
      Number(start.slice(0, 4)),
      Number(start.slice(5, 7)),
    ];
    for (const book of ["owner", "availability"])
      await ensureMonthTab(
        fake.api,
        book,
        year,
        number,
        await deps.store.units(),
      );
    const title = tabTitle(year, number);
    const grid = await fake.api.values("owner", title);
    for (const day of days.filter((d) => d.slice(0, 7) === start.slice(0, 7)))
      for (const u of units) {
        const p = cellAt(grid, u.label, u.category, day)!;
        at.set(`${u.label}|${day}`, {
          title,
          cell: `${p.rowIndex},${p.columnIndex}`,
        });
      }
  }
  const tab = (book: string, key: string) =>
    fake.tabsOf(book).find((t) => t.title === at.get(key)!.title)!;
  const cell = (book: string, key: string) =>
    tab(book, key).cells.get(at.get(key)!.cell) ?? { text: "", yellow: false };
  /** What a person does in the Owner sheet: the text changes, the colour stays. */
  const type = (key: string, text: string) =>
    tab("owner", key).cells.set(at.get(key)!.cell, {
      yellow: cell("owner", key).yellow,
      text,
    });
  const looksFree = (key: string) =>
    !cell("owner", key).text && !cell("owner", key).yellow;

  /** room-day -> the agent whose name should hold it */
  const held = new Map<string, string>();
  const booked = async () =>
    new Map(
      (
        await w.db.q<{ key: string; id: string; name: string }>(
          `select u.unit_label || '|' || (g.d::date)::text "key", b.id, b.guest_name "name"
             from public.booking_unit_allocations a
             join public.bookings b on b.id = a.booking_id
             join public.accommodation_units u on u.id = a.unit_id
             cross join lateral generate_series(a.check_in_date,
                        greatest(a.check_out_date - 1, a.check_in_date), interval '1 day') g(d)
            where a.status = 'active' and a.check_in_date >= $1 and a.check_in_date < $2`,
          [first, after],
        )
      ).map((r) => [r.key, r]),
    );
  const holdRows = async () =>
    w.db.q<{ key: string; id: string; name: string }>(
      `select u.unit_label || '|' || h.day::text "key", h.id, h.held_by "name"
         from public.room_holds h join public.accommodation_units u on u.id = h.unit_id
        where h.status = 'active' and h.day >= $1 and h.day < $2`,
      [first, after],
    );

  const backlog = (id?: string) =>
    runBacklog(deps, {
      first: id,
      limit: RETRY_WITH_SAVE,
      maxFailures: MAX_FAILURES,
      budgetMs: 30_000,
    });
  /** what the app does when the sheet's script says it was edited */
  const edited = async () => {
    await refreshHolds(deps);
    await backlog();
  };

  let guests = 0;
  /** what the app does when staff press Save on Add Booking */
  const save = async (
    start: string,
    nights: number,
    stay: number,
    rooms: (string | null)[],
    holdIds: string[] = [],
  ) => {
    const out = plus(start, nights);
    await refreshHolds(
      deps,
      new Set(occupiedDays(start, out).map(monthNumber)),
    );
    const line = (room: string | null) => ({
      stay_type_id: stay,
      tariff_paise: 100_000,
      pax: 2,
      ...(room && { unit_id: room }),
    });
    const name = `Guest ${seed}-${++guests}`;
    const payload = {
      resort_id: w.resorts.A.id,
      guest_name: name,
      guest_mobile: "9000012345",
      check_in_at: `${start}T14:00:00+05:30`,
      check_out_at: `${out}T11:00:00+05:30`,
      co_category_id: w.cat.direct,
      pricing_method: "per_person_per_night",
      ...(rooms.length > 1 ? { tariffs: rooms.map(line) } : line(rooms[0])),
      ...(holdIds.length && { hold_ids: holdIds }),
    };
    const plan = [
      {
        label: "Balance",
        due_date: start,
        amount_paise: 200_000 * nights * rooms.length,
      },
    ];
    try {
      const [r] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
        w.db.q<{ r: { id: string } }>(
          `select public.create_booking_with_advance($1, $2, null, gen_random_uuid()) r`,
          [JSON.stringify(payload), JSON.stringify(plan)],
        ),
      );
      await backlog(r.r.id);
      return { id: r.r.id, error: "" };
    } catch (e) {
      return { id: "", error: (e as Error).message };
    }
  };

  const nightsFrom = (start: string, n: number) =>
    Array.from({ length: n }, (_, i) => plus(start, i));
  const stayDays = () => {
    const start = pick(days.filter((d) => d.slice(0, 7) === first.slice(0, 7)));
    const nights = 1 + Math.floor(next() * 3);
    return { start, nights, list: nightsFrom(start, nights) };
  };
  const free = (
    room: string,
    list: string[],
    taken: Map<string, { id: string }>,
    except = "",
  ) =>
    list.every((d) => {
      const b = taken.get(`${room}|${d}`);
      return (!b || b.id === except) && !held.has(`${room}|${d}`);
    });

  const done: Record<string, number> = {};
  const count = (what: string) => (done[what] = (done[what] ?? 0) + 1);

  async function check(step: number, what: string) {
    const taken = await booked();
    const holds = new Map((await holdRows()).map((h) => [h.key, h.name]));
    const problems: string[] = [];
    for (const key of at.keys()) {
      const guest = taken.get(key)?.name;
      const agent = held.get(key);
      if (guest && agent) problems.push(`${key} is booked AND held`);
      if (holds.get(key) !== agent)
        problems.push(
          `${key}: app holds ${holds.get(key)}, sheet has ${agent}`,
        );
      const want = guest ?? agent ?? "";
      const yellow = !!(guest || agent);
      const owner = cell("owner", key);
      const seen = cell("availability", key);
      if (owner.text !== want || owner.yellow !== yellow)
        problems.push(
          `${key}: Owner shows "${owner.text}" ${owner.yellow}, want "${want}" ${yellow}`,
        );
      if (seen.text !== (yellow ? "Booked" : "") || seen.yellow !== yellow)
        problems.push(
          `${key}: Availability "${seen.text}" ${seen.yellow}, want ${yellow}`,
        );
    }
    expect(problems.slice(0, 5), `seed ${seed} step ${step}: ${what}`).toEqual(
      [],
    );
  }

  const actions: [string, number, () => Promise<boolean>][] = [
    [
      "agent types a name",
      22,
      async () => {
        const key = pick([...at.keys()].filter(looksFree));
        const name = pick(AGENTS);
        type(key, name);
        held.set(key, name);
        await edited();
        return true;
      },
    ],
    [
      "several agents type at the same moment",
      6,
      async () => {
        const keys = new Set<string>();
        for (let i = 0; i < 4; i++)
          keys.add(pick([...at.keys()].filter(looksFree)));
        for (const key of keys) {
          const name = pick(AGENTS);
          type(key, name);
          held.set(key, name);
        }
        await Promise.all([...keys].map(edited));
        return true;
      },
    ],
    [
      "agent removes a name",
      10,
      async () => {
        if (!held.size) return false;
        const key = pick([...held.keys()]);
        type(key, "");
        held.delete(key);
        await edited();
        return true;
      },
    ],
    [
      "another agent's name replaces it",
      4,
      async () => {
        if (!held.size) return false;
        const key = pick([...held.keys()]);
        const name = pick(AGENTS);
        type(key, name);
        held.set(key, name);
        await edited();
        return true;
      },
    ],
    [
      "someone types over or erases a booking",
      6,
      async () => {
        const taken = await booked();
        if (!taken.size) return false;
        type(pick([...taken.keys()]), pick(["", "Kamal"]));
        await edited();
        return true;
      },
    ],
    [
      "staff book a chosen room",
      14,
      async () => {
        const u = pick(units);
        const s = stayDays();
        const ok = free(u.label, s.list, await booked());
        const r = await save(s.start, s.nights, u.stay, [u.id]);
        expect(r.error).toBe(ok ? "" : "UNIT_TAKEN");
        return true;
      },
    ],
    [
      "staff book any free room",
      8,
      async () => {
        const u = pick(units);
        const s = stayDays();
        const taken = await booked();
        const ok = units.some(
          (x) => x.stay === u.stay && free(x.label, s.list, taken),
        );
        const r = await save(s.start, s.nights, u.stay, [null]);
        expect(r.error).toBe(ok ? "" : "NO_UNIT_FREE");
        return true;
      },
    ],
    [
      "staff book two rooms together",
      5,
      async () => {
        const u = pick(units);
        const other = units.find((x) => x.stay === u.stay && x.id !== u.id);
        if (!other) return false;
        const s = stayDays();
        const taken = await booked();
        const ok = [u, other].every((x) => free(x.label, s.list, taken));
        const r = await save(s.start, s.nights, u.stay, [u.id, other.id]);
        expect(r.error).toBe(ok ? "" : "UNIT_TAKEN");
        return true;
      },
    ],
    [
      "staff book a held room for its agent",
      10,
      async () => {
        if (!held.size) return false;
        const [label, start] = pick([...held.keys()]).split("|");
        const u = units.find((x) => x.label === label)!;
        const taken = await booked();
        const nights =
          next() < 0.5 &&
          !taken.has(`${label}|${plus(start, 1)}`) &&
          plus(start, 1) < after
            ? 2
            : 1;
        const list = nightsFrom(start, nights);
        const ids = (await holdRows())
          .filter((h) => list.some((d) => h.key === `${label}|${d}`))
          .map((h) => h.id);
        list.forEach((d) => held.delete(`${label}|${d}`));
        expect((await save(start, nights, u.stay, [u.id], ids)).error).toBe("");
        return true;
      },
    ],
    [
      "staff cancel a booking",
      10,
      async () => {
        const taken = await booked();
        if (!taken.size) return false;
        const { id } = pick([...taken.values()]);
        await cancelBooking(w, id);
        await backlog(id);
        return true;
      },
    ],
    [
      "staff change a booking's dates",
      6,
      async () => {
        const taken = await booked();
        if (!taken.size) return false;
        const { id } = pick([...taken.values()]);
        const mine = await w.db.q<{ stay: number; nights: number }>(
          `select u.stay_type_id stay, (a.check_out_date - a.check_in_date) nights
           from public.booking_unit_allocations a join public.accommodation_units u on u.id = a.unit_id
          where a.booking_id = $1 and a.status = 'active'`,
          [id],
        );
        const { nights, stay } = mine[0];
        const start = pick(
          days.filter((d) => d.slice(0, 7) === first.slice(0, 7)),
        );
        const list = nightsFrom(start, nights);
        const room = units.filter(
          (x) => x.stay === stay && free(x.label, list, taken, id),
        );
        await refreshHolds(deps, new Set(list.map(monthNumber)));
        const error = await moveBooking(w, id, offset(start), nights).then(
          () => "",
          (e: Error) => e.message,
        );
        expect(error).toBe(room.length >= mine.length ? "" : "NO_UNIT_FREE");
        await backlog(id);
        return true;
      },
    ],
    [
      "staff correct a guest's name",
      4,
      async () => {
        const taken = await booked();
        if (!taken.size) return false;
        const { id } = pick([...taken.values()]);
        const { version } = await bookingState(w, id);
        await w.db.as({ role: "authenticated", uid: w.manager }, () =>
          w.db.q(`select public.update_booking($1, $2, $3::jsonb)`, [
            id,
            version,
            JSON.stringify({
              guest_name: `Corrected ${seed}-${++guests}`,
              guest_mobile: "9000012345",
            }),
          ]),
        );
        await backlog(id);
        return true;
      },
    ],
    [
      "Google is down while staff save",
      5,
      async () => {
        const u = pick(units);
        const s = stayDays();
        const ok = free(u.label, s.list, await booked());
        await refreshHolds(deps);
        fake.state.failOn = pick(["owner", "availability"]);
        const r = await save(s.start, s.nights, u.stay, [u.id]);
        fake.state.failOn = "";
        expect(r.error).toBe(ok ? "" : "UNIT_TAKEN");
        await backlog();
        return true;
      },
    ],
    [
      "the sheet's notice is lost, staff try that room",
      4,
      async () => {
        const key = pick(
          [...at.keys()].filter(
            (k) =>
              looksFree(k) && k.split("|")[1].slice(0, 7) === first.slice(0, 7),
          ),
        );
        const [label, start] = key.split("|");
        const u = units.find((x) => x.label === label)!;
        const name = pick(AGENTS);
        type(key, name);
        held.set(key, name);
        expect((await save(start, 1, u.stay, [u.id])).error).toBe("UNIT_TAKEN");
        return true;
      },
    ],
  ];
  const total = actions.reduce((n, a) => n + a[1], 0);

  for (let step = 1; step <= STEPS; step++) {
    let roll = next() * total;
    const action = actions.find((a) => (roll -= a[1]) < 0)!;
    if (!(await action[2]())) continue;
    count(action[0]);
    await check(step, action[0]);
  }
  // the once-a-day job changes nothing that is already right
  await refreshHolds(deps);
  await backlog();
  await check(STEPS + 1, "daily job");
  console.log(`seed ${seed}, ${first.slice(0, 7)}:`, done);
}

describe("SIM: a busy month", () => {
  SEEDS.forEach((seed, index) => {
    it(`SIM-0${index + 1}: the sheets and the app agree after every action (seed ${seed})`, async () => {
      await month(seed, index);
    }, 600_000);
  });
});
