import { describe, expect, it } from "vitest";
import { calendarDayNumber, daysBetween } from "./dates.js";

const INVALID = { ok: false, error: "DATE_INVALID" };

function dayOf(date: string): number {
  const result = calendarDayNumber(date);
  if (!result.ok) throw new Error(`unexpected DATE_INVALID for ${date}`);
  return result.value;
}

describe("calendarDayNumber", () => {
  it("counts days from 1970-01-01", () => {
    expect(dayOf("1970-01-01")).toBe(0);
    expect(dayOf("1970-01-02")).toBe(1);
    expect(dayOf("1969-12-31")).toBe(-1);
    expect(dayOf("2000-03-01")).toBe(11017);
  });

  it("agrees with Date.UTC on dates across centuries and leap days", () => {
    const samples = [
      "0001-01-01", "1600-02-29", "1899-12-31", "1900-02-28", "1900-03-01", "2000-02-29",
      "2024-02-29", "2024-12-31", "2026-02-28", "2026-03-01", "2100-03-01", "9999-12-31",
    ];
    for (const date of samples) {
      const [y = 0, m = 0, d = 0] = date.split("-").map((part) => Number.parseInt(part, 10));
      const utc = new Date(0);
      utc.setUTCFullYear(y, m - 1, d); // explicit arguments: years below 100 are not remapped
      expect(dayOf(date), date).toBe(Math.round(utc.getTime() / 86_400_000));
    }
  });

  it("rejects non-existent and malformed dates with DATE_INVALID", () => {
    for (const date of ["2026-02-29", "2026-02-30", "1900-02-29", "2026-13-01", "2026-04-31", "2026-2-1", "", "2026-03-01T00:00:00Z"]) {
      expect(calendarDayNumber(date), date).toStrictEqual(INVALID);
    }
  });
});

describe("daysBetween (Date_Difference_Days = bank - ledger)", () => {
  const diff = (bank: string, ledger: string) => {
    const result = daysBetween(bank, ledger);
    return result.ok ? result.value : result.error;
  };

  it("is positive when the bank date is later and negative when earlier", () => {
    expect(diff("2026-03-05", "2026-03-02")).toBe(3);
    expect(diff("2026-03-02", "2026-03-05")).toBe(-3);
    expect(diff("2026-03-02", "2026-03-02")).toBe(0);
  });

  it("crosses month and year boundaries", () => {
    expect(diff("2026-02-01", "2026-01-31")).toBe(1);
    expect(diff("2026-01-01", "2025-12-31")).toBe(1);
    expect(diff("2026-05-01", "2026-04-28")).toBe(3);
  });

  it("handles 29 February in leap and non-leap years", () => {
    expect(diff("2024-03-01", "2024-02-28")).toBe(2);
    expect(diff("2024-03-01", "2024-02-29")).toBe(1);
    expect(diff("2026-03-01", "2026-02-28")).toBe(1);
    expect(diff("2000-03-01", "2000-02-28")).toBe(2);
    expect(diff("1900-03-01", "1900-02-28")).toBe(1);
    expect(diff("2024-12-31", "2024-01-01")).toBe(365);
    expect(diff("2026-12-31", "2026-01-01")).toBe(364);
  });

  it("returns DATE_INVALID when either date is not a real calendar day", () => {
    expect(daysBetween("2026-02-30", "2026-02-28")).toStrictEqual(INVALID);
    expect(daysBetween("2026-02-28", "2026-02-29")).toStrictEqual(INVALID);
  });
});
