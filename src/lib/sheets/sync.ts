/**
 * Writes one booking into the two spreadsheets. The Owner sheet shows the guest's name on a yellow cell; the
 * Availability sheet shows the yellow cell only.
 *
 * Every cell the booking has ever had (active and cancelled allocations) is written from what is true now: the guest
 * holding that unit on that day, or blank. So a cancellation or a move clears the old cells, without blanking a cell
 * that another booking has since taken.
 *
 * Takes its database and Sheets access as arguments; service.ts supplies the real ones.
 */
import type { SheetsApi } from "./api";
import {
  dateLabel,
  monthTabRequests,
  occupiedDays,
  rowLabel,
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
  snapshot(bookingId: string): Promise<Snapshot | null>;
  /** False when the booking changed since it was read; nothing is recorded then. */
  mark(
    bookingId: string,
    version: number,
    result: "synced" | "failed",
  ): Promise<boolean>;
}
export interface SyncDeps {
  store: SyncStore;
  sheets: SheetsApi;
  ownerSheetId: string;
  availabilitySheetId: string;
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
  const there = await find();
  if (there) return there.sheetId;
  try {
    await sheets.batchUpdate(
      spreadsheetId,
      monthTabRequests(year, month, units),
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
    // rows and columns are found by their labels, not by position
    const grid = await deps.sheets.values(spreadsheetId, title);
    for (const [cellKey, { unit, category, day }] of month.cells) {
      // the unit's row is the first of its name below its stay type's row
      const under = grid.findIndex((row) => row[0] === category);
      const label = rowLabel(unit, category);
      const rowIndex =
        under < 0
          ? -1
          : grid.findIndex((row, i) => i > under && row[0] === label);
      const columnIndex = grid[0]?.indexOf(dateLabel(day)) ?? -1;
      if (rowIndex < 0 || columnIndex < 0) {
        throw new Error(
          `The tab "${title}" has no cell for ${unit} on ${day}.`,
        );
      }
      const name = holder.get(cellKey);
      requests.push({
        updateCells: {
          start: { sheetId, rowIndex, columnIndex },
          rows: [
            {
              values: [
                name === undefined
                  ? {} // blank and white
                  : {
                      // a string value is never run as a formula
                      ...(withNames && {
                        userEnteredValue: { stringValue: name },
                      }),
                      userEnteredFormat: { backgroundColor: YELLOW },
                    },
              ],
            },
          ],
          fields: "userEnteredValue,userEnteredFormat.backgroundColor",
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

/** Never throws: the result says what happened. */
export async function syncBooking(
  deps: SyncDeps,
  bookingId: string,
): Promise<SyncResult> {
  let version: number | undefined;
  try {
    const snap = await deps.store.snapshot(bookingId);
    if (!snap) return { status: "failed", reason: "Booking not found." };
    version = snap.version;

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
    if (version === undefined) return { status: "pending", reason };
    try {
      return (await deps.store.mark(bookingId, version, "failed"))
        ? { status: "failed", reason }
        : { status: "pending", reason };
    } catch (markError) {
      return { status: "pending", reason: `${reason} ${message(markError)}` };
    }
  }
}
