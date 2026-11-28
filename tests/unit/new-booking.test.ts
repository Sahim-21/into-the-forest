import { describe, expect, it } from "vitest";
import {
  emptyForm,
  previewAmounts,
  validateBooking,
} from "@/lib/bookings/form";
import {
  bookingTotals,
  defaultSourceId,
  lineTotal,
  planFromAdvance,
  stayFor,
  timesForDates,
} from "@/lib/bookings/new-booking";

const line = (tariff: string, pax: string) => ({
  tariff,
  pax,
  stayTypeId: "1",
});
const money = {
  extra: "",
  discount: "",
  changeFinal: false,
  finalOverride: "",
};

describe("one-view Add Booking sums", () => {
  it("charges by the days between the dates; the same date is one day", () => {
    expect(stayFor("2026-12-05", "2026-12-07")).toMatchObject({
      days: 2,
      pricingMethod: "per_person_per_night",
    });
    expect(stayFor("2026-12-05", "2026-12-05")).toMatchObject({
      days: 1,
      pricingMethod: "per_person_per_stay",
    });
    expect(stayFor("2026-12-31", "2027-01-02")?.days).toBe(2);
    expect(stayFor("2026-12-07", "2026-12-05")).toBeNull();
    expect(stayFor("", "2026-12-05")).toBeNull();
  });

  it("a line is tariff x people x days, and unknown while incomplete", () => {
    expect(lineTotal(line("2500", "4"), 1)).toBe(1000000);
    expect(lineTotal(line("2500", "4"), 2)).toBe(2000000);
    expect(lineTotal(line("2500", "4"), null)).toBeNull();
    expect(lineTotal(line("", "4"), 1)).toBeNull();
    expect(lineTotal(line("2500", "0"), 1)).toBeNull();
    expect(lineTotal(line("2500", "1.5"), 1)).toBeNull();
    expect(lineTotal(line("abc", "2"), 1)).toBeNull();
  });

  it("adds the lines, extra charges and discount (once, not per day), then takes off the advance", () => {
    const t = bookingTotals(
      [line("2500", "4"), line("1000", "2")],
      2,
      { ...money, extra: "500", discount: "250" },
      "5000",
    );
    expect(t.totalPaise).toBe(2425000);
    expect(t.balancePaise).toBe(1925000);
    expect(t.advanceProblem).toBeNull();
  });

  it("a changed total wins; an empty advance is zero", () => {
    const t = bookingTotals(
      [line("2500", "4")],
      2,
      { ...money, changeFinal: true, finalOverride: "9000" },
      "",
    );
    expect(t.totalPaise).toBe(900000);
    expect(t.balancePaise).toBe(900000);
  });

  it("refuses an advance above the total, and shows nothing while a line is incomplete", () => {
    const high = bookingTotals([line("100", "1")], 1, money, "200");
    expect(high.balancePaise).toBeNull();
    expect(high.advanceProblem).toContain("more than the total");
    expect(
      bookingTotals([line("100", "1"), line("", "")], 1, money, "").totalPaise,
    ).toBeNull();
  });

  it("the plan has an Advance and a Balance row, without zero rows", () => {
    expect(planFromAdvance(50000, 150000, "2026-11-28", "2026-12-05")).toEqual([
      { label: "Advance", dueDate: "2026-11-28", amount: "500" },
      { label: "Balance", dueDate: "2026-12-05", amount: "1500" },
    ]);
    expect(planFromAdvance(200000, 0, "2026-11-28", "2026-12-05")).toHaveLength(
      1,
    );
    expect(
      planFromAdvance(0, 200000, "2026-11-28", "2026-12-05")[0].label,
    ).toBe("Balance");
  });

  it("what the screen builds passes the existing booking rules and gets the same total", () => {
    for (const checkOutDate of ["2026-12-05", "2026-12-06", "2026-12-08"]) {
      const stay = stayFor("2026-12-05", checkOutDate)!;
      const total = lineTotal(line("2500", "4"), stay.days)!;
      for (const advance of [0, 400000, total]) {
        const values = {
          ...emptyForm("2026-11-28"),
          resortId: "r",
          guestName: "A Guest",
          guestMobile: "9000000000",
          stayTypeId: "1",
          checkInDate: "2026-12-05",
          checkOutDate,
          checkInTime: stay.checkInTime,
          checkOutTime: stay.checkOutTime,
          pax: "4",
          tariff: "2500",
          coCategoryId: "1",
          pricingMethod: stay.pricingMethod,
          plan: planFromAdvance(
            advance,
            total - advance,
            "2026-11-28",
            "2026-12-05",
          ),
        };
        expect(validateBooking(values, { mode: "create" })).toEqual({});
        expect(previewAmounts(values)).toMatchObject({ finalPaise: total });
      }
    }
  });
});

describe("Edit Booking without time fields", () => {
  const saved = {
    checkInDate: "2026-12-05",
    checkOutDate: "2026-12-07",
    checkInTime: "14:00",
    checkOutTime: "11:00",
    pricingMethod: "per_person_per_night" as const,
  };

  it("unchanged dates keep exactly what was saved", () => {
    expect(timesForDates(saved, "2026-12-05", "2026-12-07")).toEqual({
      checkInTime: "14:00",
      checkOutTime: "11:00",
      pricingMethod: "per_person_per_night",
    });
  });

  it("moving a stay to one date gives valid times and one day", () => {
    expect(timesForDates(saved, "2026-12-05", "2026-12-05")).toEqual({
      checkInTime: "09:00",
      checkOutTime: "18:00",
      pricingMethod: "per_person_per_stay",
    });
  });

  it("a one-day booking made longer is charged by the day", () => {
    const oneDay = {
      checkInDate: "2026-12-05",
      checkOutDate: "2026-12-05",
      checkInTime: "09:00",
      checkOutTime: "18:00",
      pricingMethod: "per_person_per_stay" as const,
    };
    expect(timesForDates(oneDay, "2026-12-05", "2026-12-08")).toEqual({
      checkInTime: "14:00",
      checkOutTime: "11:00",
      pricingMethod: "per_person_per_night",
    });
  });

  it("an older booking with one flat price for several days stays flat", () => {
    const flat = { ...saved, pricingMethod: "per_person_per_stay" as const };
    expect(timesForDates(flat, "2026-12-05", "2026-12-09").pricingMethod).toBe(
      "per_person_per_stay",
    );
  });

  it("dates that are missing or backwards change nothing", () => {
    expect(timesForDates(saved, "2026-12-09", "2026-12-07").checkOutTime).toBe(
      "11:00",
    );
    expect(timesForDates(saved, "", "2026-12-07").pricingMethod).toBe(
      "per_person_per_night",
    );
  });
});

describe("the booking source filled in by itself", () => {
  const c = (id: number, name: string, nameMode: string, active = true) => ({
    id,
    name,
    nameMode,
    active,
  });

  it("is the switched-on choice that needs no name, Direct first", () => {
    expect(
      defaultSourceId([
        c(1, "Agent", "listed"),
        c(5, "Walk-in", "none"),
        c(4, "Direct", "none"),
      ]),
    ).toBe("4");
    expect(
      defaultSourceId([c(4, "Direct", "none", false), c(5, "Walk-in", "none")]),
    ).toBe("5");
  });

  it("is empty when no such choice exists", () => {
    expect(defaultSourceId([c(1, "Agent", "listed")])).toBe("");
    expect(defaultSourceId([])).toBe("");
  });
});
