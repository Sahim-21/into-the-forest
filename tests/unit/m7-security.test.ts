import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Rules about migration 24 (the calendar, old records and activity database functions) and about the new booking
 * link, checked by reading the source because they would be easy to break by accident later. M7S-06..
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(p, "utf8");
const migration = read(
  path.join(
    ROOT,
    "supabase/migrations/20261111000024_calendar_and_records.sql",
  ),
);

describe("M7 source rules (M7S-06..)", () => {
  it("M7S-06: the database functions only read: no data-changing or structure-changing statement in migration 24", () => {
    const code = migration
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    expect(code).not.toMatch(
      /\b(insert\s+into|update\s+public|delete\s+from|truncate|drop\s+|alter\s+|create\s+(table|view|policy|trigger|index|type|extension))\b/,
    );
    expect(code.match(/create function/g)).toHaveLength(4);
  });
  it("M7S-07: all four are SECURITY INVOKER with an empty search_path, no dynamic SQL, and only signed-in users may run them", () => {
    const code = migration
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    expect(code).not.toContain("security definer");
    expect(code.match(/set search_path = ''/g)).toHaveLength(4);
    expect(code).not.toMatch(/\bexecute\b\s+(format|')/);
    expect(code).not.toContain("format(");
    expect(code.match(/revoke all on function/g)).toHaveLength(4);
    expect(code.match(/grant execute on function/g)).toHaveLength(4);
    const grantees = [
      ...code.matchAll(/grant execute on function [^;]*? to ([^;]*);/g),
    ].map((g) => g[1].trim());
    expect(grantees).toEqual(Array(4).fill("authenticated"));
    expect(code.match(/from public, anon;/g)).toHaveLength(4);
  });
  it("M7S-08: every function refuses people who are not active before reading anything", () => {
    const parts = migration.split("create function public.").slice(1);
    expect(parts).toHaveLength(4);
    for (const p of parts) {
      const body = p.slice(p.indexOf("begin"));
      const check = body.indexOf("public.is_active_user()");
      expect(check, p.slice(0, 30)).toBeGreaterThan(-1);
      expect(check, p.slice(0, 30)).toBeLessThan(body.indexOf("return query"));
      expect(body).toContain("'NOT_ALLOWED'");
    }
  });
  it("M7S-09: the new booking link only fills in a valid check-in date, and auto-selects the single active resort from the form's own list", () => {
    const src = read(path.join(ROOT, "src/app/(app)/bookings/new/page.tsx"));
    expect(src).toContain("isIsoDate(checkinParam)");
    expect(src).toMatch(
      /options\.data\.resorts\.find\(\s*\(r\) => r\.active\)/,
    );
  });
});
