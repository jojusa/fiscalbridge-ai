import { describe, expect, it } from "vitest";
import { isUtcTimestamp } from "@fiscalbridge/financial-contracts";
import { FixedClock } from "./fixed-clock.js";

describe("FixedClock", () => {
  it("returns the start instant until advanced", () => {
    const clock = new FixedClock("2026-12-04T17:00:00Z");
    expect(clock.nowUtc()).toBe("2026-12-04T17:00:00.000Z");
    expect(clock.nowUtc()).toBe("2026-12-04T17:00:00.000Z");
    expect(isUtcTimestamp(clock.nowUtc())).toBe(true);
  });

  it("has a fixed default start", () => {
    expect(new FixedClock().nowUtc()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("advances by milliseconds or by named parts, across day and leap-day boundaries", () => {
    const clock = new FixedClock("2028-02-28T23:59:59.999Z");
    expect(clock.advance(1)).toBe("2028-02-29T00:00:00.000Z");
    expect(clock.advance({ hours: 24 })).toBe("2028-03-01T00:00:00.000Z");
    expect(clock.advance({ days: 1, hours: 1, minutes: 1, seconds: 1, milliseconds: 1 })).toBe("2028-03-02T01:01:01.001Z");
    expect(clock.nowUtc()).toBe("2028-03-02T01:01:01.001Z");
  });

  it("supports a 24-hour Session_TTL step", () => {
    const clock = new FixedClock("2026-12-04T12:00:00.000Z");
    clock.advance({ hours: 24 });
    expect(clock.nowUtc()).toBe("2026-12-05T12:00:00.000Z");
  });

  it("rejects an invalid start and negative or fractional steps without moving", () => {
    expect(() => new FixedClock("2026-02-30T00:00:00Z")).toThrow(RangeError);
    expect(() => new FixedClock("2026-01-01T00:00:00+01:00")).toThrow(RangeError);
    const clock = new FixedClock("2026-01-01T00:00:00.000Z");
    expect(() => clock.advance(-1)).toThrow(RangeError);
    expect(() => clock.advance(0.5)).toThrow(RangeError);
    expect(() => clock.advance({ hours: -1 })).toThrow(RangeError);
    expect(clock.nowUtc()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("refuses to move past year 9999", () => {
    const clock = new FixedClock("9999-12-31T23:59:59.999Z");
    expect(() => clock.advance(1)).toThrow(RangeError);
    expect(clock.nowUtc()).toBe("9999-12-31T23:59:59.999Z");
  });
});
