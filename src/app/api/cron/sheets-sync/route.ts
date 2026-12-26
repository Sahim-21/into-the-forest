import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { dailySync } from "@/lib/sheets/service";

/**
 * GET /api/cron/sheets-sync : the once-a-day backstop (vercel.json) for bookings still not in the spreadsheets.
 * Vercel sends "Authorization: Bearer CRON_SECRET". 503 when CRON_SECRET is not set, 401 for anyone else.
 * The answer holds counts only.
 */
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const say = (status: number, body: object) =>
  Response.json(body, { status, headers: NO_STORE });
const digest = (text: string) => createHash("sha256").update(text).digest();

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret) return say(503, { message: "CRON_SECRET is not set." });
  const sent = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))) {
    return say(401, { message: "Not allowed." });
  }
  return say(200, await dailySync());
}
