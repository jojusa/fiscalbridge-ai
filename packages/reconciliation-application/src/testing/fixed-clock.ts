import { isUtcTimestamp } from "@fiscalbridge/financial-contracts";
import type { ClockPort } from "../ports.js";

/** A duration for `FixedClock.advance`: milliseconds, or named non-negative integer parts. */
export type ClockAdvance =
  | number
  | {
      readonly days?: number;
      readonly hours?: number;
      readonly minutes?: number;
      readonly seconds?: number;
      readonly milliseconds?: number;
    };

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`FixedClock: ${label} must be a non-negative safe integer`);
  }
  return value;
}

function toMilliseconds(step: ClockAdvance): number {
  if (typeof step === "number") return nonNegativeInteger(step, "milliseconds");
  const total =
    nonNegativeInteger(step.days ?? 0, "days") * MS_PER_DAY +
    nonNegativeInteger(step.hours ?? 0, "hours") * MS_PER_HOUR +
    nonNegativeInteger(step.minutes ?? 0, "minutes") * MS_PER_MINUTE +
    nonNegativeInteger(step.seconds ?? 0, "seconds") * MS_PER_SECOND +
    nonNegativeInteger(step.milliseconds ?? 0, "milliseconds");
  return nonNegativeInteger(total, "total advance");
}

/**
 * Deterministic `ClockPort` for tests and examples (Requirement 15.5).
 *
 * Starts at an explicit ISO 8601 UTC instant and moves only when `advance` is
 * called, so expiry (Session_TTL) and timestamps are reproducible. It never reads
 * the system clock. `nowUtc()` always returns millisecond precision
 * (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
 *
 * Invalid arguments are programmer errors in test code and throw `RangeError`.
 */
export class FixedClock implements ClockPort {
  #epochMs: number;

  constructor(startUtc = "2026-01-01T00:00:00.000Z") {
    if (!isUtcTimestamp(startUtc)) {
      throw new RangeError(`FixedClock: start must be an ISO 8601 UTC timestamp, got "${startUtc}"`);
    }
    this.#epochMs = Date.parse(startUtc);
  }

  nowUtc(): string {
    return new Date(this.#epochMs).toISOString();
  }

  /** Moves the clock forward; returns the new `nowUtc()`. The clock never moves backward. */
  advance(step: ClockAdvance): string {
    const next = this.#epochMs + toMilliseconds(step);
    if (!isUtcTimestamp(new Date(next).toISOString())) {
      throw new RangeError("FixedClock: advance moves past year 9999");
    }
    this.#epochMs = next;
    return this.nowUtc();
  }
}
