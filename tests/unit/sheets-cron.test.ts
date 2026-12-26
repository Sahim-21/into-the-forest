/** The daily job and the Owner's retry button: who may run them, and that a save never fails over the sheets. SHC-.. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyRedirect } from "@/lib/auth/routes";

const daily = vi.fn(async () => ({ synced: 2, failed: 0, pending: 0 }));
const retry = vi.fn(async () => ({ synced: 1, failed: 1, pending: 0 }));
const afterSave = vi.fn(async () => undefined);
const requireUser = vi.fn(async () => undefined);
const queued: (() => Promise<void>)[] = [];
let outsideRequest = false;

vi.mock("next/server", () => ({
  connection: async () => undefined,
  after: (task: () => Promise<void>) => {
    if (outsideRequest) throw new Error("outside a request");
    queued.push(task);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/session", () => ({ requireUser }));
vi.mock("@/lib/sheets/service", () => ({
  dailySync: daily,
  retryUnsynced: retry,
  syncAfterSave: afterSave,
}));

const { GET } = await import("@/app/api/cron/sheets-sync/route");
const { retryFailedSyncsAction } = await import("@/lib/sheets/actions");
const { queueSheetSync } = await import("@/lib/sheets/trigger");

const ask = (authorization?: string) =>
  GET(
    new Request("http://app/api/cron/sheets-sync", {
      headers: authorization ? { authorization } : {},
    }),
  );
afterEach(() => vi.unstubAllEnvs());

describe("SHC: running the sync", () => {
  it("SHC-01: the job is closed without CRON_SECRET, and to anyone without it", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await ask("Bearer ")).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "s3cret-value");
    for (const wrong of [
      undefined,
      "s3cret-value",
      "Bearer nope",
      "Bearer s3cret-valuex",
    ]) {
      expect((await ask(wrong)).status).toBe(401);
    }
    expect(daily).not.toHaveBeenCalled();
    const ok = await ask("Bearer s3cret-value");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ synced: 2, failed: 0, pending: 0 });
  });

  it("SHC-02: the button asks for the Owner before doing anything", async () => {
    requireUser.mockRejectedValueOnce(new Error("redirect"));
    await expect(retryFailedSyncsAction()).rejects.toThrow("redirect");
    expect(retry).not.toHaveBeenCalled();
    expect(await retryFailedSyncsAction()).toContain("1 written");
    expect(requireUser).toHaveBeenLastCalledWith({ role: "owner" });
  });

  it("SHC-03: a save only queues the sync, and is not failed by it", async () => {
    queueSheetSync("booking-1");
    expect(afterSave).not.toHaveBeenCalled();
    await queued[0]();
    expect(afterSave).toHaveBeenCalledWith("booking-1");
    outsideRequest = true;
    expect(() => queueSheetSync("booking-2")).not.toThrow();
  });

  it("SHC-04: the proxy rules would send the job to sign-in, so the proxy must skip it", async () => {
    expect(proxyRedirect("/api/cron/sheets-sync", "", false)).not.toBeNull();
    const { config } = await import("@/proxy");
    const matches = (path: string) =>
      new RegExp(`^${config.matcher[0]}$`).test(path);
    expect(matches("/api/cron/sheets-sync")).toBe(false);
    expect(matches("/dashboard")).toBe(true);
    expect(matches("/api/sheets/health")).toBe(true);
  });
});
