import { describe, expect, it } from "vitest";
import { listArgs } from "@/lib/bookings/list";
import { monthRange, parseListFilter, rangedHref } from "@/lib/bookings/range";

const TODAY = "2026-11-28";

describe("Bookings date range", () => {
  it("months run from the 1st to the last day, across years and leap years", () => {
    expect(monthRange(TODAY, 0)).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(monthRange("2026-12-31", 1)).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
    });
    expect(monthRange("2028-03-31", -1)).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });

  it("opens on this month by check-in date", () => {
    const { f, range } = parseListFilter({}, TODAY);
    expect(range).toBe("this-month");
    expect(listArgs(f)).toMatchObject({
      p_date_type: "check_in",
      p_from: "2026-11-01",
      p_to: "2026-11-30",
    });
  });

  it("can be changed: next month, last month, booking date, all dates", () => {
    expect(parseListFilter({ range: "next-month" }, TODAY).f.from).toBe(
      "2026-12-01",
    );
    expect(parseListFilter({ range: "last-month" }, TODAY).f.to).toBe(
      "2026-10-31",
    );
    expect(parseListFilter({ dateType: "booking" }, TODAY).f.dateType).toBe(
      "booking",
    );
    const all = parseListFilter({ range: "all" }, TODAY).f;
    expect([all.from, all.to]).toEqual([null, null]);
  });

  it("custom dates are used only for Custom (the form always sends its hidden date boxes)", () => {
    const dates = { from: "2026-01-05", to: "2026-02-10" };
    expect(
      parseListFilter({ range: "custom", ...dates }, TODAY).f,
    ).toMatchObject(dates);
    expect(parseListFilter(dates, TODAY).range).toBe("custom");
    expect(
      parseListFilter({ range: "this-month", ...dates }, TODAY).f.from,
    ).toBe("2026-11-01");
  });

  it("a search looks at all dates", () => {
    const { f } = parseListFilter({ q: "asha", range: "this-month" }, TODAY);
    expect([f.q, f.from, f.to]).toEqual(["asha", null, null]);
  });

  it("an unknown range falls back to this month", () => {
    expect(parseListFilter({ range: "century" }, TODAY).range).toBe(
      "this-month",
    );
  });

  it("page links keep the range and the date used", () => {
    const all = parseListFilter({ range: "all", dateType: "booking" }, TODAY);
    const href = rangedHref(all.f, all.range, { page: 2 });
    expect(href).toContain("range=all");
    expect(href).toContain("dateType=booking");
    expect(href).toContain("page=2");
    const month = parseListFilter({}, TODAY);
    expect(rangedHref(month.f, month.range)).not.toContain("from=");
    const custom = parseListFilter(
      { range: "custom", from: "2026-01-05", to: "2026-02-10" },
      TODAY,
    );
    expect(rangedHref(custom.f, custom.range)).toContain("from=2026-01-05");
  });
});
