import { describe, expect, it } from "vitest";
import { parseDate, type DateFormat } from "./date.js";

const date = (value: string) => ({ ok: true, value });
const invalid = { ok: false, error: "DATE_INVALID" };

describe("parseDate", () => {
  it.each<[string, DateFormat, string]>([
    ["2026-02-28", "YYYY-MM-DD", "2026-02-28"],
    ["28/02/2026", "DD/MM/YYYY", "2026-02-28"],
    ["02/28/2026", "MM/DD/YYYY", "2026-02-28"],
    ["  2026-12-31 ", "YYYY-MM-DD", "2026-12-31"],
    ["01/01/0001", "DD/MM/YYYY", "0001-01-01"],
    ["12/31/9999", "MM/DD/YYYY", "9999-12-31"],
  ])("parses %j as %s", (text, format, expected) => {
    expect(parseDate(text, format)).toEqual(date(expected));
  });

  it("accepts 29 February only in leap years", () => {
    expect(parseDate("2028-02-29", "YYYY-MM-DD")).toEqual(date("2028-02-29"));
    expect(parseDate("29/02/2000", "DD/MM/YYYY")).toEqual(date("2000-02-29"));
    expect(parseDate("2026-02-29", "YYYY-MM-DD")).toEqual(invalid);
    expect(parseDate("02/29/1900", "MM/DD/YYYY")).toEqual(invalid);
  });

  it.each<[string, DateFormat]>([
    ["2026-02-30", "YYYY-MM-DD"],
    ["2026-04-31", "YYYY-MM-DD"],
    ["2026-13-01", "YYYY-MM-DD"],
    ["2026-00-10", "YYYY-MM-DD"],
    ["2026-01-00", "YYYY-MM-DD"],
    ["0000-01-01", "YYYY-MM-DD"],
    ["30/02/2026", "DD/MM/YYYY"],
    ["02/30/2026", "MM/DD/YYYY"],
    ["13/31/2026", "MM/DD/YYYY"],
  ])("rejects the non-existent date %j (%s)", (text, format) => {
    expect(parseDate(text, format)).toEqual(invalid);
  });

  it.each<[string, DateFormat]>([
    ["", "YYYY-MM-DD"],
    ["2026-2-28", "YYYY-MM-DD"],
    ["2026/02/28", "YYYY-MM-DD"],
    ["28/02/2026", "YYYY-MM-DD"],
    ["2026-02-28", "DD/MM/YYYY"],
    ["1/2/2026", "DD/MM/YYYY"],
    ["28-02-2026", "DD/MM/YYYY"],
    ["2026-02-28T00:00", "YYYY-MM-DD"],
    ["+026-02-28", "YYYY-MM-DD"],
    ["2026-0a-28", "YYYY-MM-DD"],
    ["٢٠٢٦-٠٢-٢٨", "YYYY-MM-DD"],
    ["2026-02-28".repeat(1000), "YYYY-MM-DD"],
  ])("rejects %j in format %s as DATE_INVALID", (text, format) => {
    expect(parseDate(text, format)).toEqual(invalid);
  });

  it("reads day and month positions from the configured format", () => {
    expect(parseDate("03/04/2026", "DD/MM/YYYY")).toEqual(date("2026-04-03"));
    expect(parseDate("03/04/2026", "MM/DD/YYYY")).toEqual(date("2026-03-04"));
  });
});
