import { connection } from "next/server";
import { getSession } from "@/lib/auth/session";
import { checkSheetsSetup } from "@/lib/sheets/service";

/**
 * GET /api/sheets/health : can the app reach the database and both spreadsheets? Owner only, because each visit
 * calls Google. Reads only and writes nothing. Answers carry no keys.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;
const say = (status: number, body: object) =>
  Response.json(body, { status, headers: NO_STORE });

export async function GET() {
  await connection();
  const session = await getSession();
  if (session.state === "anonymous") {
    return say(401, { message: "Please sign in first." });
  }
  if (session.state !== "ok" || session.user.role !== "owner") {
    return say(403, { message: "Only the Owner can run this check." });
  }
  const result = await checkSheetsSetup();
  return say(result.ok ? 200 : 503, result);
}
