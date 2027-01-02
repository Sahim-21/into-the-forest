/** Shared by the sheet sync tests: the database side run as the server, a stand-in for Google, and booking helpers. */
import type { SheetsApi } from "@/lib/sheets/api";
import type { ActiveHold, HoldChanges } from "@/lib/sheets/holds";
import type { Snapshot, SyncStore } from "@/lib/sheets/sync";
import type { Unit } from "@/lib/sheets/grid";
import { createBooking, dateOffset, type World } from "./fixtures";

/** Runs one query as the server and returns its column "r". */
type One = <T>(sql: string, params?: unknown[]) => Promise<T>;

export function testStore(w: World): SyncStore {
  // one connection: two calls at once would swap each other's role, so they queue
  let last: Promise<unknown> = Promise.resolve();
  return storeOn(<T>(sql: string, params: unknown[] = []) => {
    const next = last.then(() =>
      w.db.as({ role: "service_role" }, async () => {
        const [row] = await w.db.q<{ r: T }>(sql, params);
        return row.r;
      }),
    );
    last = next.catch(() => undefined);
    return next;
  });
}

export function storeOn(one: One): SyncStore {
  return {
    claim: (holder, seconds) =>
      one<boolean>(`select public.claim_sheets_sync_lock($1, $2) r`, [
        holder,
        seconds,
      ]),
    renew: (holder, seconds) =>
      one<boolean>(`select public.renew_sheets_sync_lock($1, $2) r`, [
        holder,
        seconds,
      ]),
    backlog: (limit, maxFailures, first) =>
      one<{ waiting: number; ids: string[] }>(
        `select public.sheets_sync_backlog($1, $2, $3) r`,
        [limit, maxFailures, first],
      ),
    release: (holder) =>
      one<boolean>(`select public.release_sheets_sync_lock($1) r`, [holder]),
    units: () => one<Unit[]>(`select public.sheets_units() r`),
    applyHolds: (from, to, cells) =>
      one<HoldChanges>(`select public.apply_sheet_holds($1, $2, $3::jsonb) r`, [
        from,
        to,
        JSON.stringify(cells),
      ]),
    activeHolds: (from, to) =>
      one<ActiveHold[]>(
        `select coalesce(jsonb_agg(jsonb_build_object('unit', u.unit_label, 'category', s.name, 'day', h.day,
                                                     'name', h.held_by)), '[]'::jsonb) r
           from public.room_holds h
           join public.accommodation_units u on u.id = h.unit_id
           join public.stay_types s on s.id = u.stay_type_id
          where h.status = 'active' and h.day between $1 and $2`,
        [from, to],
      ),
    markHoldsPainted: (ids) =>
      one<boolean>(`select public.mark_holds_painted($1::uuid[]) r`, [ids]),
    snapshot: (id) =>
      one<Snapshot | null>(`select public.sheets_sync_snapshot($1) r`, [id]),
    mark: (id, version, result) =>
      one<boolean>(`select public.mark_sheets_sync($1, $2, $3) r`, [
        id,
        version,
        result,
      ]),
  };
}

export interface FakeCell {
  text: string;
  yellow: boolean;
}

export function fakeSheets() {
  type Tab = {
    sheetId: number;
    title: string;
    cells: Map<string, FakeCell>;
  };
  const books = new Map<string, Tab[]>();
  const tabsOf = (id: string) => books.get(id) ?? books.set(id, []).get(id)!;
  const state = { calls: 0, failOn: "" };
  const api: SheetsApi = {
    async tabs(id) {
      state.calls++;
      return tabsOf(id).map(({ sheetId, title }) => ({ sheetId, title }));
    },
    async values(id, title) {
      state.calls++;
      const tab = tabsOf(id).find((t) => t.title === title)!;
      const grid: string[][] = [];
      for (const [key, cell] of tab.cells) {
        const [r, c] = key.split(",").map(Number);
        while (grid.length <= r) grid.push([]);
        while (grid[r].length <= c) grid[r].push("");
        grid[r][c] = cell.text;
      }
      return grid;
    },
    async batchUpdate(id, requests) {
      state.calls++;
      if (state.failOn === id) throw new Error("Sheets API error 500: boom");
      /* eslint-disable @typescript-eslint/no-explicit-any */
      for (const request of requests as any[]) {
        if (request.addSheet) {
          const p = request.addSheet.properties;
          tabsOf(id).splice(p.index ?? tabsOf(id).length, 0, {
            sheetId: p.sheetId,
            title: p.title,
            cells: new Map(),
          });
        } else if (request.insertDimension) {
          const { sheetId, startIndex, endIndex } =
            request.insertDimension.range;
          const tab = tabsOf(id).find((t) => t.sheetId === sheetId)!;
          tab.cells = new Map(
            [...tab.cells].map(([key, cell]) => {
              const [r, c] = key.split(",").map(Number);
              return [
                `${r >= startIndex ? r + endIndex - startIndex : r},${c}`,
                cell,
              ];
            }),
          );
        } else if (request.updateCells) {
          const { start, rows, fields } = request.updateCells;
          // a write of the look only leaves what is typed there
          const valueToo = String(fields).includes("userEnteredValue");
          const tab = tabsOf(id).find((t) => t.sheetId === start.sheetId)!;
          rows.forEach((row: any, r: number) =>
            row.values.forEach((v: any, c: number) => {
              const bg = v.userEnteredFormat?.backgroundColor;
              const at = `${start.rowIndex + r},${start.columnIndex + c}`;
              tab.cells.set(at, {
                text: valueToo
                  ? (v.userEnteredValue?.stringValue ?? "")
                  : (tab.cells.get(at)?.text ?? ""),
                yellow: bg?.red === 1 && bg?.blue === 0,
              });
            }),
          );
        }
      }
      /* eslint-enable @typescript-eslint/no-explicit-any */
    },
  };
  /** Every yellow or written room cell below the header, as "unit | date | text". */
  const marked = (id: string) =>
    tabsOf(id).flatMap((tab) => {
      // the date row: below the banner, or first on an older tab
      const header = Number(
        [...tab.cells]
          .find(([, c]) => c.text === "Date" || c.text === "Unit")![0]
          .split(",")[0],
      );
      return [...tab.cells]
        .filter(
          ([key, cell]) =>
            (cell.yellow || cell.text) &&
            parseInt(key) > header &&
            Number(key.split(",")[1]) > 0,
        )
        .map(([key, cell]) => {
          const [r, c] = key.split(",").map(Number);
          return `${tab.cells.get(`${r},0`)!.text} | ${tab.cells.get(`${header},${c}`)!.text} | ${cell.text}`;
        });
    });
  return { api, state, tabsOf, marked };
}

/** A booking with its unit, saved the way the app leaves it. */
export async function bookWithUnit(
  w: World,
  guest: string,
  checkInOffset: number,
  nights = 1,
) {
  const b = await createBooking(w, { checkInOffset, nights });
  await w.db.q(`update public.bookings set guest_name = $2 where id = $1`, [
    b.id,
    guest,
  ]);
  await w.db.q(`select public.allocate_booking_units($1)`, [b.id]);
  return b.id;
}

/** The same, moved to the glass dormitory before it gets its unit. */
export async function bookGlass(
  w: World,
  guest: string,
  checkInOffset: number,
) {
  const b = await createBooking(w, { checkInOffset });
  await w.db.q(
    `update public.bookings set guest_name = $2,
       stay_type_id = (select id from public.stay_types where name like 'Glass Dormitory%')
     where id = $1`,
    [b.id, guest],
  );
  await w.db.q(`select public.allocate_booking_units($1)`, [b.id]);
  return b.id;
}

export const bookingState = async (w: World, id: string) =>
  (
    await w.db.q<{
      version: number;
      status: string;
      attempts: number;
      written: boolean;
      updated: string;
      audits: number;
    }>(
      `select version, sheets_sync_status status, sheets_sync_attempts attempts, last_synced_at is not null written,
              updated_at::text updated,
              (select count(*)::int from public.audit_logs l where l.booking_id = b.id) audits
         from public.bookings b where id = $1`,
      [id],
    )
  )[0];

export const cancelBooking = async (w: World, id: string) => {
  const { version } = await bookingState(w, id);
  await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q(
      `select public.cancel_booking($1, $2, 'cancelled', null, 0, 'guest cancelled', null, null)`,
      [id, version],
    ),
  );
};

export const moveBooking = async (
  w: World,
  id: string,
  checkInOffset: number,
  nights = 1,
) => {
  const { version } = await bookingState(w, id);
  const payload = {
    check_in_at: `${await dateOffset(w.db, checkInOffset)}T14:00:00+05:30`,
    check_out_at: `${await dateOffset(w.db, checkInOffset + nights)}T11:00:00+05:30`,
  };
  await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q(`select public.update_booking($1, $2, $3::jsonb)`, [
      id,
      version,
      JSON.stringify(payload),
    ]),
  );
};
