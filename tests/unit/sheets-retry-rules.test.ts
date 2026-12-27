/** Which retry path stops at the failure cap: only the one that runs after a save. SHR-.. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_FAILURES, RETRY_WITH_SAVE } from "@/lib/sheets/runner";

const run = vi.hoisted(() =>
  vi.fn(async () => ({ synced: 0, failed: 0, pending: 0 })),
);
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/sheets/runner", async (original) => ({
  ...(await original<typeof import("@/lib/sheets/runner")>()),
  runBacklog: run,
}));

const service = await import("@/lib/sheets/service");
const optionsOf = async (path: () => Promise<unknown>) => {
  run.mockClear();
  await path();
  return (run.mock.calls[0] as unknown[])[1];
};

beforeAll(() => {
  vi.stubEnv("GOOGLE_OWNER_SHEET_ID", "owner");
  vi.stubEnv("GOOGLE_AVAILABILITY_SHEET_ID", "availability");
});

describe("SHR: retry rules", () => {
  it("SHR-01: after a save, the failure cap applies", async () => {
    expect(await optionsOf(() => service.syncAfterSave("b1"))).toMatchObject({
      first: "b1",
      limit: RETRY_WITH_SAVE,
      maxFailures: MAX_FAILURES,
    });
  });

  it("SHR-02: the daily job retries however often a booking has failed", async () => {
    expect(await optionsOf(service.dailySync)).toMatchObject({
      limit: 100,
      maxFailures: null,
    });
  });

  it("SHR-03: so does the Owner's button, as before", async () => {
    expect(await optionsOf(service.retryUnsynced)).toMatchObject({
      limit: 20,
      maxFailures: null,
    });
  });
});
