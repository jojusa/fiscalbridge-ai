import { describe, expect, it } from "vitest";
import { checkFormatProfile } from "./format-profile.js";

const DEFAULT_FORMAT = { delimiter: ",", decimal: ".", thousands: "", dateFormat: "YYYY-MM-DD" } as const;

describe("checkFormatProfile", () => {
  it("accepts the Default_Format_Profile and regional variants", () => {
    expect(checkFormatProfile(DEFAULT_FORMAT)).toEqual({ ok: true, value: DEFAULT_FORMAT });
    const regional = { delimiter: ";", decimal: ",", thousands: ".", dateFormat: "DD/MM/YYYY" };
    expect(checkFormatProfile(regional)).toEqual({ ok: true, value: regional });
    const spaced = { delimiter: "\t", decimal: ",", thousands: " ", dateFormat: "MM/DD/YYYY" };
    expect(checkFormatProfile(spaced)).toEqual({ ok: true, value: spaced });
  });

  it("rejects equal decimal and thousands separators with FORMAT_PROFILE_INVALID", () => {
    expect(checkFormatProfile({ ...DEFAULT_FORMAT, thousands: "." })).toEqual({ ok: false, error: "FORMAT_PROFILE_INVALID" });
    expect(checkFormatProfile({ ...DEFAULT_FORMAT, decimal: ",", thousands: "," })).toEqual({
      ok: false,
      error: "FORMAT_PROFILE_INVALID",
    });
  });

  it("rejects values outside the contract schema with FORMAT_PROFILE_INVALID", () => {
    expect(checkFormatProfile({ ...DEFAULT_FORMAT, decimal: "'" })).toEqual({ ok: false, error: "FORMAT_PROFILE_INVALID" });
    expect(checkFormatProfile({ ...DEFAULT_FORMAT, dateFormat: "YYYY/MM/DD" })).toEqual({ ok: false, error: "FORMAT_PROFILE_INVALID" });
    expect(checkFormatProfile(null)).toEqual({ ok: false, error: "FORMAT_PROFILE_INVALID" });
  });
});
