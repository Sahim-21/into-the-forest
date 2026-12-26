import { after } from "next/server";

/**
 * Call after a booking was saved. The sheets are written once the answer has gone to the browser, so nobody waits for
 * Google, and nothing that goes wrong there can undo or fail the save: the booking stays unsynced and is retried.
 */
export function queueSheetSync(bookingId: string): void {
  try {
    after(async () => {
      const { syncAfterSave } = await import("./service");
      await syncAfterSave(bookingId);
    });
  } catch (error) {
    console.error(
      `Sheet sync was not queued: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
