/**
 * Agents hold a room by typing their name in the Owner sheet. This reads those names, records them, and colours the
 * cells: yellow while held, white once the name is removed. In the Owner sheet only the colour is written, never the
 * text, so nothing an agent is typing is overwritten. The Availability sheet also gets "Booked" in a held cell; typing
 * in it does nothing.
 */
import { randomUUID } from "node:crypto";
import { todayIst } from "@/lib/dates";
import {
  BOOKED,
  cellAt,
  dateLabel,
  headerRowOf,
  INK,
  monthOf,
  rowLabel,
  tabTitle,
  YELLOW,
  type Unit,
} from "./grid";
import {
  ensureMonthTab,
  LEASE_SECONDS,
  whileHeld,
  type SyncDeps,
} from "./sync";

export interface HeldCell {
  unit: string;
  category: string;
  day: string;
}
export interface HoldChanges {
  draw: (HeldCell & { id: string })[];
  clear: (HeldCell & { id: string })[];
}
export interface TypedCell {
  unit: string;
  day: string;
  name: string;
}
export type ActiveHold = HeldCell & { name: string };

/** A month as a number, 2027 January being 202701. */
export const monthNumber = (isoDate: string) =>
  Number(isoDate.slice(0, 4)) * 100 + Number(isoDate.slice(5, 7));

/** The unit cells with text in a month grid, for the days from `from` on. */
function typedCells(
  grid: string[][],
  units: Unit[],
  days: readonly string[],
): TypedCell[] {
  const header = headerRowOf(grid);
  if (!header) return [];
  const columns = days.map((day) => [day, header.indexOf(dateLabel(day))]);
  const out: TypedCell[] = [];
  let category = "";
  for (const row of grid) {
    const first = row[0] ?? "";
    if (units.some((u) => u.category === first)) {
      category = first;
      continue;
    }
    const unit = units.find(
      (u) => u.category === category && rowLabel(u.label, u.category) === first,
    );
    if (!unit) continue;
    for (const [day, column] of columns as [string, number][]) {
      const name = column < 0 ? "" : (row[column] ?? "").trim();
      if (name) out.push({ unit: unit.label, day, name });
    }
  }
  return out;
}

/** `word` is written in a held cell and taken out of a freed one. Left out, only the colour changes. */
async function paint(
  deps: SyncDeps,
  spreadsheetId: string,
  sheetId: number,
  changes: HoldChanges,
  grid: string[][],
  word?: string,
): Promise<void> {
  const request = (cell: HeldCell, held: boolean) => {
    const at = cellAt(grid, cell.unit, cell.category, cell.day);
    const value = held && {
      ...(word && { userEnteredValue: { stringValue: word } }),
      userEnteredFormat: {
        backgroundColor: YELLOW,
        textFormat: { foregroundColorStyle: INK },
      },
    };
    return (
      at && {
        updateCells: {
          start: { sheetId, ...at },
          rows: [{ values: [value || {}] }],
          fields: `${word ? "userEnteredValue," : ""}userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.foregroundColorStyle`,
        },
      }
    );
  };
  const requests = [
    ...changes.draw.map((c) => request(c, true)),
    ...changes.clear.map((c) => request(c, false)),
  ].filter((r) => r !== null);
  if (requests.length) {
    await deps.sheets.batchUpdate(spreadsheetId, requests);
  }
}

/**
 * Reads the month tabs of the Owner sheet, from today on. `months` limits it to those months (202701). The caller
 * must hold the sync turn.
 */
export async function readHolds(
  deps: SyncDeps,
  months?: ReadonlySet<number>,
): Promise<void> {
  const today = todayIst();
  const tabs = (await deps.sheets.tabs(deps.ownerSheetId)).filter((t) => {
    const month = monthOf(t.title);
    return month >= monthNumber(today) && (!months || months.has(month));
  });
  if (!tabs.length) return;
  const units = await deps.store.units();
  for (const tab of tabs) {
    const month = monthOf(tab.title);
    const year = Math.floor(month / 100);
    const number = month % 100;
    const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
    const days = Array.from({ length }, (_, i) =>
      new Date(Date.UTC(year, number - 1, i + 1)).toISOString().slice(0, 10),
    ).filter((day) => day >= today);
    if (!days.length) continue;
    const grid = await deps.sheets.values(deps.ownerSheetId, tab.title);
    // without its date row the tab cannot be read, and reading it as empty would release every hold
    if (!headerRowOf(grid)) continue;
    const last = days[days.length - 1];
    // only an emptied cell frees a room: a hold whose cell has gone from the tab (a row or a date deleted) stays
    const gone = (await deps.store.activeHolds(days[0], last)).filter(
      (hold) => !cellAt(grid, hold.unit, hold.category, hold.day),
    );
    const changes = await deps.store.applyHolds(days[0], last, [
      ...typedCells(grid, units, days),
      ...gone.map(({ unit, day, name }) => ({ unit, day, name })),
    ]);
    if (!changes.draw.length && !changes.clear.length) continue;
    await paint(deps, deps.ownerSheetId, tab.sheetId, changes, grid);
    const availability = await ensureMonthTab(
      deps.sheets,
      deps.availabilitySheetId,
      year,
      number,
      units,
    );
    await paint(
      deps,
      deps.availabilitySheetId,
      availability,
      changes,
      await deps.sheets.values(
        deps.availabilitySheetId,
        tabTitle(year, number),
      ),
      BOOKED,
    );
    await deps.store.markHoldsPainted(
      [...changes.draw, ...changes.clear].map((c) => c.id),
    );
  }
}

/**
 * Takes the sync turn and reads the holds. False when it could not; holds already recorded still apply then.
 * Never throws.
 */
export async function refreshHolds(
  deps: SyncDeps,
  months?: ReadonlySet<number>,
): Promise<boolean> {
  const holder = randomUUID();
  const { store, waitMs = 30_000, pollMs = 500 } = deps;
  try {
    const giveUpAt = Date.now() + waitMs;
    while (!(await store.claim(holder, LEASE_SECONDS))) {
      if (Date.now() >= giveUpAt) return false;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    try {
      const sheets = whileHeld(deps.sheets, store, holder);
      await readHolds({ ...deps, sheets }, months);
      return true;
    } finally {
      await store.release(holder).catch(() => undefined);
    }
  } catch (error) {
    console.error(
      `Agent holds were not read: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/** Google counts its limit on reads by the minute, so a refused look is worth taking again shortly. */
const RETRY_AFTER_MS = [20_000, 40_000];

/** refreshHolds, tried again when it could not: for when the sheet's notice is all that will bring a name in. */
export async function refreshHoldsPatiently(
  deps: SyncDeps,
  months?: ReadonlySet<number>,
  waits: readonly number[] = RETRY_AFTER_MS,
): Promise<boolean> {
  for (const wait of waits) {
    if (await refreshHolds(deps, months)) return true;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return refreshHolds(deps, months);
}
