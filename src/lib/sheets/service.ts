import "server-only";
/**
 * The sync with the real database and the real spreadsheets. Nothing calls this yet: wiring it to run after a
 * booking is saved is the next step.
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
import type { Unit } from "./grid";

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
