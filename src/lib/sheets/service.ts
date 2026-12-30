import "server-only";
/**
 * The sync with the real database and the real spreadsheets. It runs after a booking is saved (trigger.ts), from the
 * Owner's retry button (actions.ts) and once a day (/api/cron/sheets-sync).
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { googleSheets } from "./api";
import {
  ensureMonthTab as ensureTab,
  syncBooking,
  type Snapshot,
  type SyncDeps,
  type SyncResult,
  type SyncStore,
} from "./sync";
import { occupiedDays, type Unit } from "./grid";
import {
  monthNumber,
  refreshHolds,
  refreshHoldsPatiently,
  type HoldChanges,
} from "./holds";
import {
  MAX_FAILURES,
  RETRY_WITH_SAVE,
  runBacklog,
  type RunOptions,
  type RunResult,
} from "./runner";

function databaseStore(): SyncStore {
  const db = createAdminClient();
  const unwrap = <T>(r: {
    data: unknown;
    error: { message: string } | null;
  }) => {
    if (r.error) throw new Error(`Database error: ${r.error.message}`);
    return r.data as T;
  };
  return {
    async units() {
      return unwrap<Unit[]>(await db.rpc("sheets_units"));
    },
    async applyHolds(from, to, cells) {
      return unwrap<HoldChanges>(
        await db.rpc("apply_sheet_holds", {
          p_from: from,
          p_to: to,
          p_cells: cells.map((c) => ({ ...c })),
        }),
      );
    },
    async activeHolds(from, to) {
      const rows = unwrap<
        {
          day: string;
          held_by: string;
          accommodation_units: {
            unit_label: string;
            stay_types: { name: string };
          };
        }[]
      >(
        await db
          .from("room_holds")
          .select(
            "day, held_by, accommodation_units(unit_label, stay_types(name))",
          )
          .eq("status", "active")
          .gte("day", from)
          .lte("day", to),
      );
      return rows.map((r) => ({
        unit: r.accommodation_units.unit_label,
        category: r.accommodation_units.stay_types.name,
        day: r.day,
        name: r.held_by,
      }));
    },
    async markHoldsPainted(ids) {
      return unwrap<boolean>(
        await db.rpc("mark_holds_painted", { p_ids: ids }),
      );
    },
    async snapshot(id) {
      return unwrap<Snapshot | null>(
        await db.rpc("sheets_sync_snapshot", { p_booking: id }),
      );
    },
    async mark(id, version, result) {
      return unwrap<boolean>(
        await db.rpc("mark_sheets_sync", {
          p_booking: id,
          p_expected_version: version,
          p_result: result,
        }),
      );
    },
    async claim(holder, seconds) {
      return unwrap<boolean>(
        await db.rpc("claim_sheets_sync_lock", {
          p_holder: holder,
          p_seconds: seconds,
        }),
      );
    },
    async renew(holder, seconds) {
      return unwrap<boolean>(
        await db.rpc("renew_sheets_sync_lock", {
          p_holder: holder,
          p_seconds: seconds,
        }),
      );
    },
    async backlog(limit, maxFailures, first) {
      return unwrap<{ waiting: number; ids: string[] }>(
        await db.rpc("sheets_sync_backlog", {
          p_limit: limit,
          p_max_failures: maxFailures ?? undefined,
          p_first: first ?? undefined,
        }),
      );
    },
    async release(holder) {
      return unwrap<boolean>(
        await db.rpc("release_sheets_sync_lock", { p_holder: holder }),
      );
    },
  };
}

function realDeps(): SyncDeps {
  const ownerSheetId = process.env.GOOGLE_OWNER_SHEET_ID;
  const availabilitySheetId = process.env.GOOGLE_AVAILABILITY_SHEET_ID;
  if (!ownerSheetId || !availabilitySheetId) {
    throw new Error("The two spreadsheet ids are not configured.");
  }
  return {
    store: databaseStore(),
    sheets: googleSheets,
    ownerSheetId,
    availabilitySheetId,
  };
}

export async function ensureMonthTab(
  spreadsheetId: string,
  year: number,
  month: number,
): Promise<number> {
  const units = await databaseStore().units();
  return ensureTab(googleSheets, spreadsheetId, year, month, units);
}

async function run(options: RunOptions): Promise<RunResult> {
  let deps: SyncDeps;
  try {
    deps = realDeps();
  } catch (error) {
    // not configured: everything stays waiting
    console.error(
      `Sheet sync is not set up: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { synced: 0, failed: 0, pending: 0 };
  }
  return runBacklog(deps, options);
}

/**
 * Reads agents' names before the app shows or gives out rooms, for the months of those days. Short and never throws:
 * if Google cannot be reached, the holds recorded earlier still apply.
 */
export async function refreshHoldsFor(from: string, to: string): Promise<void> {
  try {
    await refreshHolds(
      { ...realDeps(), waitMs: 4_000 },
      new Set(occupiedDays(from, to).map(monthNumber)),
    );
  } catch (error) {
    console.error(
      `Agent holds were not read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The Owner sheet was edited: read it, then write any booking that was typed over. */
export async function sheetWasEdited(month: number | null): Promise<boolean> {
  let deps: SyncDeps;
  try {
    deps = realDeps();
  } catch (error) {
    console.error(
      `Sheet sync is not set up: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
  // a shorter wait for the turn than usual, so that every try fits in the request's time
  const read = await refreshHoldsPatiently(
    { ...deps, waitMs: 15_000 },
    month ? new Set([month]) : undefined,
  );
  await runBacklog(deps, {
    limit: RETRY_WITH_SAVE,
    maxFailures: MAX_FAILURES,
    budgetMs: 100_000,
  });
  return read;
}

/** After a save: that booking, then a few older ones still waiting. */
export const syncAfterSave = (bookingId: string) =>
  run({
    first: bookingId,
    limit: RETRY_WITH_SAVE,
    maxFailures: MAX_FAILURES,
    budgetMs: 200_000,
  });

/** The Owner's button: also the ones the app has stopped trying. Short, as someone is waiting. */
export const retryUnsynced = () =>
  run({ limit: 20, maxFailures: null, budgetMs: 45_000 });

/**
 * The once-a-day backstop. It also tries the ones that have failed too often to be retried by a save, so that an
 * outage mends itself; one that is broken for good costs one try a day.
 */
export async function dailySync(): Promise<RunResult> {
  try {
    await refreshHolds(realDeps());
  } catch (error) {
    console.error(
      `Agent holds were not read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return run({ limit: 100, maxFailures: null, budgetMs: 240_000 });
}

export async function syncBookingToSheets(
  bookingId: string,
): Promise<SyncResult> {
  let deps: SyncDeps;
  try {
    deps = realDeps();
  } catch (error) {
    // not configured: the booking stays 'pending'
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Sheet sync is not set up: ${reason}`);
    return { status: "pending", reason };
  }
  return syncBooking(deps, bookingId);
}

export interface SheetsCheck {
  ok: boolean;
  database: string;
  ownerSheet: string;
  availabilitySheet: string;
}

/**
 * Can this copy of the app reach everything the sync needs? Reads only: the unit list through the secret key, and the
 * tab names of both spreadsheets through the Google key.
 */
export async function checkSheetsSetup(): Promise<SheetsCheck> {
  const attempt = async (step: () => Promise<unknown>) => {
    try {
      await step();
      return "ok";
    } catch (error) {
      return error instanceof Error ? error.message : "failed";
    }
  };
  const tabsOf = (variable: string) => async () => {
    const id = process.env[variable];
    if (!id) throw new Error(`${variable} is not set.`);
    await googleSheets.tabs(id);
  };
  const [database, ownerSheet, availabilitySheet] = await Promise.all([
    attempt(() => databaseStore().units()),
    attempt(tabsOf("GOOGLE_OWNER_SHEET_ID")),
    attempt(tabsOf("GOOGLE_AVAILABILITY_SHEET_ID")),
  ]);
  return {
    ok: [database, ownerSheet, availabilitySheet].every((r) => r === "ok"),
    database,
    ownerSheet,
    availabilitySheet,
  };
}
