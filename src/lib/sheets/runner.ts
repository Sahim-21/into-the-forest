/**
 * Writes the bookings that still need it, one after another. A booking just saved goes first; a few older unwritten
 * ones follow, so a failure is retried by the next save without anyone doing anything.
 */
import { syncBooking, type SyncDeps } from "./sync";

/** How many older bookings a save retries, and after how many failures the app stops retrying one by itself. */
export const RETRY_WITH_SAVE = 3;
export const MAX_FAILURES = 5;

export interface Backlog {
  waiting: number;
  ids: string[];
}
export interface RunOptions {
  first?: string;
  limit: number;
  maxFailures: number | null;
  /** No new booking is started after this long. */
  budgetMs: number;
}
export interface RunResult {
  synced: number;
  failed: number;
  pending: number;
}

/** Never throws. */
export async function runBacklog(
  deps: SyncDeps,
  options: RunOptions,
): Promise<RunResult> {
  const result: RunResult = { synced: 0, failed: 0, pending: 0 };
  const stopAt = Date.now() + options.budgetMs;
  let ids: string[];
  try {
    ({ ids } = await deps.store.backlog(
      options.limit,
      options.maxFailures,
      options.first ?? null,
    ));
  } catch (error) {
    console.error(
      `Sheet sync could not list what is waiting: ${error instanceof Error ? error.message : String(error)}`,
    );
    return result;
  }
  for (const id of ids) {
    const left = stopAt - Date.now();
    if (left <= 0) break;
    const { status } = await syncBooking(
      { ...deps, waitMs: Math.min(deps.waitMs ?? 30_000, left) },
      id,
    );
    result[status]++;
  }
  return result;
}
