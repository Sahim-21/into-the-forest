import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { monthOf } from "@/lib/sheets/grid";
import { sheetWasEdited } from "@/lib/sheets/service";

/**
 * POST /api/sheets/changed {"tab": "January 2027"} : the script in the Owner sheet says someone edited it
 * (scripts/owner-sheet-hook.gs). It only makes the app read the sheet again. 503 when SHEET_HOOK_SECRET is not set, 401 for
 * anyone without it. That secret can be seen by people who may edit the sheet, so it must open nothing else.
 */
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const say = (status: number, body: object) =>
  Response.json(body, { status, headers: NO_STORE });
const digest = (text: string) => createHash("sha256").update(text).digest();

export async function POST(request: Request) {
  await connection();
  const secret = process.env.SHEET_HOOK_SECRET;
  if (!secret) return say(503, { message: "SHEET_HOOK_SECRET is not set." });
  const sent = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))) {
    return say(401, { message: "Not allowed." });
  }
  const body = (await request.json().catch(() => null)) as {
    tab?: unknown;
  } | null;
  const month = typeof body?.tab === "string" ? monthOf(body.tab) : 0;
  const read = await sheetWasEdited(month || null);
  return say(read ? 200 : 503, { read });
}
