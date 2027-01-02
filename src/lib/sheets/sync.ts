/**
 * Writes one booking into the two spreadsheets. The Owner sheet shows the guest's name on a yellow cell; the
 * Availability sheet shows "Booked" there, never a name.
 *
 * Every cell the booking has ever had (active and cancelled allocations) is written from what is true now: the guest
 * holding that unit on that day, or blank. So a cancellation or a move clears the old cells, without blanking a cell
 * that another booking has since taken.
 *
 * Syncs take turns (migration 39): the booking is read only once the turn is held, so a sync that waited writes what
 * is true now.
 *
 * Takes its database and Sheets access as arguments; service.ts supplies the real ones.
 */
import { randomUUID } from "node:crypto";
import type { SheetsApi } from "./api";
import {
  monthNumber,
  readHolds,
  type ActiveHold,
  type HoldChanges,
  type TypedCell,
} from "./holds";
import {
  BOOKED,
  cellAt,
  INK,
  monthOf,
  monthTabRequests,
  occupiedDays,
  tabTitle,
  YELLOW,
  type Unit,
} from "./grid";

interface Stay {
  unit: string;
  check_in: string;
  check_out: string;
}
export interface Snapshot {
  version: number;
  allocations: (Stay & {
    category: string;
    status: "active" | "cancelled";
  })[];
  occupied: (Stay & { guest_name: string })[];
  units: Unit[];
}
export interface SyncStore {
  units(): Promise<Unit[]>;
  /** What the Owner sheet says from one day to another (migration 42). */
  applyHolds(
    from: string,
    to: string,
    cells: TypedCell[],
  ): Promise<HoldChanges>;
  markHoldsPainted(ids: string[]): Promise<boolean>;
  /** The holds recorded from one day to another. */
  activeHolds(from: string, to: string): Promise<ActiveHold[]>;
  snapshot(bookingId: string): Promise<Snapshot | null>;
  /** False when the booking changed since it was read; nothing is recorded then. */
  mark(
    bookingId: string,
    version: number,
    result: "synced" | "failed",
  ): Promise<boolean>;
  /** Takes the one turn if it is free. */
  claim(holder: string, seconds: number): Promise<boolean>;
  /** Keeps the turn. False once anyone else has had it since. */
  renew(holder: string, seconds: number): Promise<boolean>;
  release(holder: string): Promise<boolean>;
  /** What still needs writing (migration 40). */
  backlog(
    limit: number,
    maxFailures: number | null,
    first: string | null,
  ): Promise<{ waiting: number; ids: string[] }>;
}
export interface SyncDeps {
  store: SyncStore;
  sheets: SheetsApi;
  ownerSheetId: string;
  availabilitySheetId: string;
  /** How long to wait for the turn, and how often to ask. */
  waitMs?: number;
  pollMs?: number;
}

/**
 * How long a turn lasts unless renewed. It is renewed before every call to Google, and one call (sign-in included)
 * gives up after 40 seconds, so a turn cannot run out under a call in progress.
 */
export const LEASE_SECONDS = 60;

class TurnLost extends Error {
  constructor() {
    super("Another sync took over.");
  }
}
export type SyncResult =
  | { status: "synced"; cellsWritten: number }
  | { status: "pending"; reason: string }
  | { status: "failed"; reason: string };

/** Makes the month's tab if it is not there. Returns its sheet id. */
export async function ensureMonthTab(
  sheets: SheetsApi,
  spreadsheetId: string,
  year: number,
  month: number,
  units: Unit[],
): Promise<number> {
  const title = tabTitle(year, month);
  const find = async () =>
    (await sheets.tabs(spreadsheetId)).find((t) => t.title === title);
  const tabs = await sheets.tabs(spreadsheetId);
  const there = tabs.find((t) => t.title === title);
  if (there) return there.sheetId;
  // months stay in date order: before the first later month, else at the end
  const later = tabs.findIndex((t) => monthOf(t.title) > year * 100 + month);
  try {
    await sheets.batchUpdate(
      spreadsheetId,
      monthTabRequests(year, month, units, later < 0 ? tabs.length : later),
    );
  } catch (error) {
    // someone else may have made it a moment ago
    const made = await find();
    if (made) return made.sheetId;
    throw error;
  }
  return year * 100 + month;
}

async function writeCells(
  deps: SyncDeps,
  spreadsheetId: string,
  snap: Snapshot,
  withNames: boolean,
): Promise<number> {
  // every unit-day this booking has ever had, grouped by month; `active` says the month's tab must exist
  const months = new Map<
    string,
    {
      active: boolean;
      cells: Map<string, { unit: string; category: string; day: string }>;
    }
  >();
  for (const a of snap.allocations) {
    for (const day of occupiedDays(a.check_in, a.check_out)) {
      const key = day.slice(0, 7);
      const month = months.get(key) ?? { active: false, cells: new Map() };
      month.active ||= a.status === "active";
      month.cells.set(`${a.unit}|${day}`, {
        unit: a.unit,
        category: a.category,
        day,
      });
      months.set(key, month);
    }
  }
  const holder = new Map<string, string>();
  for (const o of snap.occupied) {
    for (const day of occupiedDays(o.check_in, o.check_out)) {
      holder.set(`${o.unit}|${day}`, o.guest_name);
    }
  }

  const requests: object[] = [];
  for (const [key, month] of [...months].sort()) {
    const year = Number(key.slice(0, 4));
    const number = Number(key.slice(5, 7));
    const title = tabTitle(year, number);
    let sheetId: number;
    if (month.active) {
      sheetId = await ensureMonthTab(
        deps.sheets,
        spreadsheetId,
        year,
        number,
        snap.units,
      );
    } else {
      // only cells to clear: with no tab there is nothing to clear
      const tab = (await deps.sheets.tabs(spreadsheetId)).find(
        (t) => t.title === title,
      );
      if (!tab) continue;
      sheetId = tab.sheetId;
    }
    const grid = await deps.sheets.values(spreadsheetId, title);
    for (const [cellKey, { unit, category, day }] of month.cells) {
      // the unit's row is the first of its name below its stay type's row
      const at = cellAt(grid, unit, category, day);
      if (!at) {
        throw new Error(
          `The tab "${title}" has no cell for ${unit} on ${day}.`,
        );
      }
      const name = holder.get(cellKey);
      requests.push({
        updateCells: {
          start: { sheetId, ...at },
          rows: [
            {
              values: [
                name === undefined
                  ? {} // blank and white
                  : {
                      // a string value is never run as a formula
                      userEnteredValue: {
                        stringValue: withNames ? name : BOOKED,
                      },
                      userEnteredFormat: {
                        backgroundColor: YELLOW,
                        textFormat: { foregroundColorStyle: INK },
                      },
                    },
              ],
            },
          ],
          fields:
            "userEnteredValue,userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.foregroundColorStyle",
        },
      });
    }
  }
  if (requests.length) {
    await deps.sheets.batchUpdate(spreadsheetId, requests);
  }
  return requests.length;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The same Sheets access, renewing the turn before each call. */
export function whileHeld(
  sheets: SheetsApi,
  store: SyncStore,
  holder: string,
): SheetsApi {
  const keep = async () => {
    if (!(await store.renew(holder, LEASE_SECONDS))) throw new TurnLost();
  };
  return {
    async tabs(id) {
      await keep();
      return sheets.tabs(id);
    },
    async values(id, title) {
      await keep();
      return sheets.values(id, title);
    },
    async batchUpdate(id, requests) {
      await keep();
      return sheets.batchUpdate(id, requests);
    },
  };
}

/**
 * Waits for the turn, syncs the booking, gives the turn up. Never throws: the result says what happened. A booking
 * that could not get a turn stays 'pending'.
 */
export async function syncBooking(
  deps: SyncDeps,
  bookingId: string,
): Promise<SyncResult> {
  const holder = randomUUID();
  const { store, waitMs = 30_000, pollMs = 500 } = deps;
  try {
    const giveUpAt = Date.now() + waitMs;
    while (!(await store.claim(holder, LEASE_SECONDS))) {
      if (Date.now() >= giveUpAt) {
        return { status: "pending", reason: "Another sync is still running." };
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  } catch (error) {
    const reason = message(error);
    console.error(`Sheet sync of booking ${bookingId} failed: ${reason}`);
    return { status: "pending", reason };
  }
  try {
    const sheets = whileHeld(deps.sheets, store, holder);
    return await syncHeld({ ...deps, sheets }, bookingId);
  } finally {
    // if this fails the turn simply runs out
    await store.release(holder).catch((error: unknown) => {
      console.error(`Sheet sync turn not released: ${message(error)}`);
    });
  }
}

async function syncHeld(
  deps: SyncDeps,
  bookingId: string,
): Promise<SyncResult> {
  let version: number | undefined;
  try {
    let snap = await deps.store.snapshot(bookingId);
    if (!snap) return { status: "failed", reason: "Booking not found." };
    version = snap.version;

    // agents' names are read before anything is written over the sheet, then the booking is read again with them
    if (snap.allocations.length) {
      await readHolds(
        deps,
        new Set(
          snap.allocations.flatMap((a) =>
            occupiedDays(a.check_in, a.check_out).map(monthNumber),
          ),
        ),
      );
      snap = (await deps.store.snapshot(bookingId))!;
      version = snap.version;
    }

    let cellsWritten = 0;
    if (snap.allocations.length) {
      cellsWritten += await writeCells(deps, deps.ownerSheetId, snap, true);
      cellsWritten += await writeCells(
        deps,
        deps.availabilitySheetId,
        snap,
        false,
      );
    }
    return (await deps.store.mark(bookingId, version, "synced"))
      ? { status: "synced", cellsWritten }
      : {
          status: "pending",
          reason: "The booking changed while it was being written.",
        };
  } catch (error) {
    const reason = message(error);
    console.error(`Sheet sync of booking ${bookingId} failed: ${reason}`);
    if (version === undefined || error instanceof TurnLost) {
      return { status: "pending", reason };
    }
    try {
      return (await deps.store.mark(bookingId, version, "failed"))
        ? { status: "failed", reason }
        : { status: "pending", reason };
    } catch (markError) {
      return { status: "pending", reason: `${reason} ${message(markError)}` };
    }
  }
}
