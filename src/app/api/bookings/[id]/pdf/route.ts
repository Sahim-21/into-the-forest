import { connection } from "next/server";
import { getSession } from "@/lib/auth/session";
import { loadLogo, type LogoClient } from "@/lib/pdf/logo";
import { buildModel, downloadName, parsePdfData } from "@/lib/pdf/model";
import { renderBookingPdf } from "@/lib/pdf/render";
import { isUuid } from "@/lib/storage/files";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/bookings/[id]/pdf : the booking's PDF, to hand to the guest. It is drawn from the booking as it is at that
 * moment, sent to the person who asked and NOT kept anywhere: no file is stored.
 *   - Only a signed-in, active person gets it (401 / 403 otherwise). The booking is read AS that person, through the
 *     database function pdf_booking_data, so the database's own rules apply. The secret key is not used.
 *   - Nothing is cached and nothing about a guest is written to a log. Error answers say what to do, never what broke.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;
const say = (status: number, message: string) =>
  Response.json({ message }, { status, headers: NO_STORE });

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  await connection();
  const session = await getSession();
  if (session.state === "anonymous") return say(401, "Please sign in first.");
  if (session.state !== "ok")
    return say(403, "This account cannot download bookings.");

  const { id } = await ctx.params;
  const notFound = () => say(404, "That booking was not found.");
  if (!isUuid(id)) return notFound();

  const failed = () =>
    say(
      500,
      "The PDF could not be made. Nothing was changed. Please try again.",
    );
  try {
    const supabase = await createClient();
    const read = await supabase.rpc("pdf_booking_data", { p_booking: id });
    if (read.error)
      return /NOT_FOUND/.test(read.error.message) ? notFound() : failed();
    const data = parsePdfData(read.data);
    const model = buildModel(data, { generatedAt: new Date() });
    const logo = await loadLogo(
      supabase as unknown as LogoClient,
      data.booking.logo_path,
    );
    const file = await renderBookingPdf(model, logo);
    return new Response(new Uint8Array(file), {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${downloadName(model.code)}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return failed();
  }
}
