import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resortChoices, resortNameMap } from "@/lib/resorts";

/** How the resorts are listed and read. M7N-09.. */
const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("one read of the resorts (M7N-09..)", () => {
  it("M7N-09: the choices keep a switched-off resort (marked closed) and the names are the plain names", () => {
    const list = [
      { id: "a", name: "Alpha", active: true },
      { id: "b", name: "Beta", active: false },
    ];
    expect(resortChoices(list)).toEqual([
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta (closed)" },
    ]);
    expect([...resortNameMap(list)]).toEqual([
      ["a", "Alpha"],
      ["b", "Beta"],
    ]);
    expect(resortChoices([])).toEqual([]);
    expect(resortNameMap([]).size).toBe(0);
  });
  it("M7N-10: the one read runs as the signed-in person (server client, plain select, same table as before)", () => {
    const src = read("src/lib/bookings/data.ts");
    const fn = src.slice(src.indexOf("export async function loadResorts"));
    const body = fn.slice(
      0,
      fn.indexOf("export async function loadResortNames"),
    );
    expect(body).toContain("await createClient()");
    expect(body).toContain('.from("resorts")');
    expect(body).toContain('.select("id, name, is_active")');
    expect(body).not.toMatch(/admin|SECRET/);
  });
});
