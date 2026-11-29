/**
 * The booking PDF is made when asked for and kept nowhere: the REAL route against the REAL database function
 * `pdf_booking_data`, rendering a REAL file with the bundled font. Only the sign-in and the network client are stood in
 * for. PDFD-..
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dateOffset, setupWorld, uid, type World } from "./fixtures";
import { logoFormat, loadLogo, type LogoClient } from "@/lib/pdf/logo";

const h = vi.hoisted(() => ({
  w: null as unknown,
  session: "ok" as string,
  actor: "" as string,
  uploads: 0,
  broken: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => ({ state: h.session }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (_name: string, args: { p_booking: string }) => {
      const w = h.w as World;
      if (h.broken) return { data: null, error: { message: "boom secret" } };
      try {
        const [{ r }] = await w.db.as(
          { role: "authenticated", uid: h.actor },
          () =>
            w.db.q<{ r: unknown }>(`select public.pdf_booking_data($1) as r`, [
              args.p_booking,
            ]),
        );
        return { data: r, error: null };
      } catch (e) {
        return { data: null, error: e as Error };
      }
    },
    storage: {
      from: () => ({
        upload: async () => (h.uploads++, { error: null }),
        download: async () => ({ data: null, error: null }),
      }),
    },
  }),
}));

import { GET } from "@/app/api/bookings/[id]/pdf/route";

let w: World;
let id = "";
const get = (bookingId: string) =>
  GET(new Request(`http://x/api/bookings/${bookingId}/pdf`), {
    params: Promise.resolve({ id: bookingId }),
  });
const stored = async () => {
  const [c] = await w.db.q<{ v: number; f: number }>(
    `select (select count(*) from public.booking_pdf_versions)::int v, (select count(*) from storage.objects)::int f`,
  );
  return [c.v, c.f];
};

beforeAll(async () => {
  w = await setupWorld();
  h.w = w;
  const today = await dateOffset(w.db, 0);
  const later = await dateOffset(w.db, 5);
  const [{ r }] = await w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q<{ r: { id: string } }>(
      `select public.create_booking($1::jsonb, $2::jsonb, $3::uuid) as r`,
      [
        JSON.stringify({
          resort_id: w.resorts.A.id,
          guest_name: "Sample Guest",
          guest_mobile: "+91 98765 43210",
          stay_type_id: w.stayTypeId,
          pax: 2,
          booking_date: today,
          check_in_at: `${later}T14:00:00+05:30`,
          check_out_at: `${later}T18:00:00+05:30`,
          co_category_id: w.cat.direct,
          pricing_method: "per_person_per_stay",
          tariff_paise: 250000,
        }),
        JSON.stringify([
          { label: "Balance", due_date: later, amount_paise: 500000 },
        ]),
        uid(),
      ],
    ),
  );
  id = r.id;
});
beforeEach(() => {
  h.session = "ok";
  h.actor = w.manager;
  h.broken = false;
});

describe("downloading a booking PDF (PDFD-..)", () => {
  it("PDFD-01: a signed-in person gets a real PDF named after the booking, and nothing is stored", async () => {
    const before = await stored();
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="AAA-\d{4}-\d{6}\.pdf"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const file = Buffer.from(await res.arrayBuffer());
    expect(file.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await stored()).toEqual(before);
    expect(h.uploads).toBe(0);
  });

  it("PDFD-02: not signed in = 401, switched off = 403", async () => {
    h.session = "anonymous";
    expect((await get(id)).status).toBe(401);
    h.session = "disabled";
    expect((await get(id)).status).toBe(403);
  });

  it("PDFD-03: a wrong or unknown booking = 404", async () => {
    expect((await get("not-a-booking")).status).toBe(404);
    expect((await get(uid())).status).toBe(404);
  });

  it("PDFD-04: a failure says what to do and never what broke", async () => {
    h.broken = true;
    const res = await get(id);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).toContain("Please try again");
    expect(body).not.toContain("secret");
  });

  it("PDFD-05: only a real PNG or JPEG logo is used; anything else means 'no logo'", async () => {
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0,
    ]);
    const client = (file: Buffer | null): LogoClient => ({
      storage: {
        from: () => ({
          download: async () =>
            file
              ? {
                  data: {
                    arrayBuffer: async () => new Uint8Array(file).buffer,
                  },
                  error: null,
                }
              : { data: null, error: { message: "missing" } },
        }),
      },
    });
    expect(logoFormat(png)).toBe("png");
    expect(logoFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(logoFormat(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect((await loadLogo(client(png), "r/x.png"))?.format).toBe("png");
    expect(await loadLogo(client(png), "r/x.webp")).toBeNull();
    expect(await loadLogo(client(null), "r/x.png")).toBeNull();
    expect(
      await loadLogo(client(Buffer.alloc(3 * 1024 * 1024, 0x89)), "r/x.png"),
    ).toBeNull();
    expect(await loadLogo(client(png), null)).toBeNull();
  });
});
