import { describe, expect, it } from "vitest";
import { RATE_LIMIT_POLICIES, createRateLimiter } from "./rate-limit";

/** A manual clock in epoch milliseconds. */
function manualClock(start = Date.parse("2026-12-01T08:00:00.000Z")) {
  let now = start;
  return {
    nowMs: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

function consumeMany(limiter: ReturnType<typeof createRateLimiter>, key: string, policy: "general" | "explanation", count: number) {
  return Array.from({ length: count }, () => limiter.consume(key, policy).allowed);
}

describe("createRateLimiter", () => {
  it("uses 60/min general and 5/min explanation policies", () => {
    expect(RATE_LIMIT_POLICIES.general).toEqual({ capacity: 60, windowMs: 60_000 });
    expect(RATE_LIMIT_POLICIES.explanation).toEqual({ capacity: 5, windowMs: 60_000 });
  });

  it("allows 60 general requests in a burst and denies the 61st with Retry-After", () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ nowMs: clock.nowMs });
    expect(consumeMany(limiter, "a", "general", 60).every(Boolean)).toBe(true);
    expect(limiter.consume("a", "general")).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it("refills one general token per second", () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ nowMs: clock.nowMs });
    consumeMany(limiter, "a", "general", 60);
    clock.advance(999);
    expect(limiter.consume("a", "general").allowed).toBe(false);
    clock.advance(1);
    expect(limiter.consume("a", "general").allowed).toBe(true);
    expect(limiter.consume("a", "general").allowed).toBe(false);
    clock.advance(60_000);
    expect(consumeMany(limiter, "a", "general", 61).filter(Boolean)).toHaveLength(60);
  });

  it("allows 5 explanation requests per minute and refills one every 12 seconds", () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ nowMs: clock.nowMs });
    expect(consumeMany(limiter, "a", "explanation", 6)).toEqual([true, true, true, true, true, false]);
    expect(limiter.consume("a", "explanation")).toEqual({ allowed: false, retryAfterSeconds: 12 });
    clock.advance(11_999);
    expect(limiter.consume("a", "explanation").allowed).toBe(false);
    clock.advance(1);
    expect(limiter.consume("a", "explanation").allowed).toBe(true);
  });

  it("keeps keys and policies independent", () => {
    const limiter = createRateLimiter({ nowMs: manualClock().nowMs });
    consumeMany(limiter, "a", "explanation", 5);
    expect(limiter.consume("a", "explanation").allowed).toBe(false);
    expect(limiter.consume("b", "explanation").allowed).toBe(true);
    expect(limiter.consume("a", "general").allowed).toBe(true);
  });

  it("never refills when the clock moves backward", () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ nowMs: clock.nowMs });
    consumeMany(limiter, "a", "explanation", 5);
    clock.advance(-120_000);
    expect(limiter.consume("a", "explanation").allowed).toBe(false);
  });

  it("stays within maxKeys, dropping refilled buckets before active ones", () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ nowMs: clock.nowMs, maxKeys: 3 });
    consumeMany(limiter, "busy", "explanation", 5);
    limiter.consume("idle-1", "general");
    limiter.consume("idle-2", "general");
    clock.advance(60_000);
    // idle-1 and idle-2 refilled completely; the busy explanation bucket refilled too after 60 s,
    // so drain it again to make it the only bucket worth keeping.
    consumeMany(limiter, "busy", "explanation", 5);
    limiter.consume("new", "general");
    expect(limiter.size()).toBeLessThanOrEqual(3);
    expect(limiter.consume("busy", "explanation").allowed).toBe(false);
  });

  it("rejects invalid configuration", () => {
    expect(() => createRateLimiter({ nowMs: () => 0, maxKeys: 0 })).toThrow(RangeError);
    expect(() =>
      createRateLimiter({ nowMs: () => 0, policies: { general: { capacity: 0, windowMs: 1 }, explanation: { capacity: 1, windowMs: 1 } } }),
    ).toThrow(RangeError);
  });
});
