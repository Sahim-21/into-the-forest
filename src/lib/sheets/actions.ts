"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { retryUnsynced } from "./service";

/** The Owner's "Retry failed syncs" button: tries what is waiting, however often it has failed before. */
export async function retryFailedSyncsAction(): Promise<string> {
  await requireUser({ role: "owner" });
  const r = await retryUnsynced();
  revalidatePath("/dashboard");
  if (r.synced + r.failed + r.pending === 0) {
    return "Nothing could be tried. Please try again in a few minutes.";
  }
  return `${r.synced} written to the sheets, ${r.failed + r.pending} still waiting from this try.`;
}
