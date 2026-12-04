import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_FC_SEED, MIN_NUM_RUNS, createFcConfig, fcConfig, resolveSeed } from "./fc-config.js";

describe("resolveSeed", () => {
  it("falls back to the fixed default when FC_SEED is unset or blank", () => {
    expect(resolveSeed(undefined)).toBe(DEFAULT_FC_SEED);
    expect(resolveSeed("   ")).toBe(DEFAULT_FC_SEED);
  });

  it("accepts 32-bit integers, including the bounds", () => {
    expect(resolveSeed("42")).toBe(42);
    expect(resolveSeed(" -7 ")).toBe(-7);
    expect(resolveSeed("2147483647")).toBe(2_147_483_647);
    expect(resolveSeed("-2147483648")).toBe(-2_147_483_648);
  });

  it("rejects non-integer or out-of-range values", () => {
    for (const bad of ["abc", "1.5", "1e3", "2147483648", "-2147483649", "12345678901"]) {
      expect(() => resolveSeed(bad)).toThrow(/FC_SEED must be a 32-bit integer/);
    }
  });
});

describe("fcConfig", () => {
  it("runs at least 100 cases and reads the seed from FC_SEED", () => {
    expect(fcConfig.numRuns).toBeGreaterThanOrEqual(MIN_NUM_RUNS);
    expect(createFcConfig({ FC_SEED: "123" }).seed).toBe(123);
    expect(createFcConfig({}).seed).toBe(DEFAULT_FC_SEED);
  });

  it("executes exactly numRuns cases for a passing property", () => {
    let runs = 0;
    fc.assert(
      fc.property(fc.integer(), () => {
        runs += 1;
      }),
      fcConfig,
    );
    expect(runs).toBe(fcConfig.numRuns);
  });

  it("reports seed and counterexample path when a property fails", () => {
    const config = createFcConfig({ FC_SEED: "99" });
    let message = "";
    try {
      fc.assert(
        fc.property(fc.integer({ min: 0, max: 1000 }), (n) => n < 10),
        config,
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/Replay with FC_SEED=99 and path "\d+(:\d+)*"/);
    expect(message).toContain("Counterexample: [10]");
  });

  it("reports seed and path for asynchronous properties too", async () => {
    const config = createFcConfig({ FC_SEED: "7" });
    await expect(
      fc.assert(
        fc.asyncProperty(fc.boolean(), (b) => Promise.resolve(b)),
        config,
      ),
    ).rejects.toThrow(/Replay with FC_SEED=7 and path "\d+(:\d+)*"/);
  });
});
