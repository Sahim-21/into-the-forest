/** GET /api/sheets/health: only the Owner, and it reports what failed. SHH-.. */
import { describe, expect, it, vi } from "vitest";

const session = vi.fn();
const check = vi.fn();
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/auth/session", () => ({ getSession: () => session() }));
vi.mock("@/lib/sheets/service", () => ({ checkSheetsSetup: () => check() }));

const { GET } = await import("@/app/api/sheets/health/route");

describe("SHH: spreadsheet connection check", () => {
  it("SHH-01: visitors, blocked accounts and managers are refused and Google is not called", async () => {
    for (const [state, status] of [
      [{ state: "anonymous" }, 401],
      [{ state: "blocked" }, 403],
      [{ state: "ok", user: { role: "manager" } }, 403],
    ] as const) {
      session.mockResolvedValueOnce(state);
      expect((await GET()).status).toBe(status);
    }
    expect(check).not.toHaveBeenCalled();
  });

  it("SHH-02: the Owner gets the result, 200 when all is well and 503 when not", async () => {
    session.mockResolvedValue({ state: "ok", user: { role: "owner" } });
    for (const [ok, status] of [
      [true, 200],
      [false, 503],
    ] as const) {
      check.mockResolvedValueOnce({ ok });
      const res = await GET();
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ ok });
    }
  });
});
