import { err, isUtcTimestamp, ok, type LlmUsage, type Result } from "@fiscalbridge/financial-contracts";

/*
 * Global_AI_Limits (Requirement 10.20, design §7).
 *
 * Process-wide limits for real LLM calls: calls per minute, concurrent calls,
 * calls per UTC day and tokens per UTC day. The Web_App composition root
 * creates ONE limiter per process from `AI_GLOBAL_CALLS_PER_MINUTE`,
 * `AI_GLOBAL_MAX_CONCURRENT`, `AI_GLOBAL_DAILY_CALLS` and
 * `AI_GLOBAL_DAILY_TOKENS` and passes it to every AI_Explainer, so all
 * sessions share the same counters. This module reads no environment
 * variable, no system clock and no timer: time comes from the injected clock.
 *
 * Accounting:
 *  - `tryReserve(estimatedTokens)` admits one call only when every limit still
 *    has room, then counts it at once (concurrency slot, a start time in the
 *    one-minute sliding window, one daily call and `estimatedTokens` daily
 *    tokens). The check and the count happen in one synchronous step, so two
 *    concurrent requests cannot both take the last slot.
 *  - Per minute: a sliding window of 60,000 ms over admitted start times
 *    (`start > now − 60,000 ms`). The window holds at most `callsPerMinute`
 *    entries, so memory is bounded by the configuration, not by traffic.
 *  - Per UTC day: the day is the `YYYY-MM-DD` prefix of the clock timestamp;
 *    daily calls and tokens restart at 0 when it changes.
 *  - `finish(usage)` is called when the provider call settles: it releases the
 *    concurrency slot and, when the provider reported usage, replaces the
 *    estimate by `inputTokens + outputTokens` (same UTC day only). Without
 *    usage the estimate stays counted. A call that was made stays counted as
 *    a daily and per-minute call even when it failed or timed out.
 *  - `cancel()` undoes the whole reservation when no call was made (for
 *    example the session quota refused it).
 *  - A clock value that is not an ISO 8601 UTC timestamp refuses the call
 *    (fail closed).
 * A limit of 0 refuses every call. Counters are in memory and per process
 * (single-process guarantee only, like the In_Memory_Adapter).
 */

export interface GlobalAiLimits {
  /** `AI_GLOBAL_CALLS_PER_MINUTE`: admitted calls in any 60-second window. */
  readonly callsPerMinute: number;
  /** `AI_GLOBAL_MAX_CONCURRENT`: calls in flight at the same time. */
  readonly maxConcurrent: number;
  /** `AI_GLOBAL_DAILY_CALLS`: admitted calls per UTC day. */
  readonly dailyCalls: number;
  /** `AI_GLOBAL_DAILY_TOKENS`: input plus output tokens per UTC day. */
  readonly dailyTokens: number;
}

/** Clock used by the AI layer; structurally identical to the Application_Layer ClockPort. */
export interface AiClockPort {
  /** Current time as an ISO 8601 UTC timestamp. */
  nowUtc(): string;
}

export interface GlobalAiReservation {
  /** The provider call settled: release the concurrency slot; reported usage replaces the token estimate. */
  finish(usage?: LlmUsage): void;
  /** No provider call was made: undo every count of this reservation. */
  cancel(): void;
}

/** Current counters, for tests and diagnostics (no session data). */
export interface GlobalAiUsage {
  readonly day: string;
  readonly active: number;
  readonly callsInLastMinute: number;
  readonly callsToday: number;
  readonly tokensToday: number;
}

export interface GlobalAiLimiter {
  tryReserve(estimatedTokens: number): Result<GlobalAiReservation, "AI_GLOBAL_LIMIT_REACHED">;
  usage(): GlobalAiUsage;
}

export type GlobalAiLimitsErrorCode = "AI_GLOBAL_LIMITS_INVALID";

const WINDOW_MS = 60_000;

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Creates the process-wide limiter. Each limit must be a non-negative safe integer. */
export function createGlobalAiLimiter(limits: GlobalAiLimits, clock: AiClockPort): Result<GlobalAiLimiter, GlobalAiLimitsErrorCode> {
  if (![limits.callsPerMinute, limits.maxConcurrent, limits.dailyCalls, limits.dailyTokens].every(isCount)) {
    return err("AI_GLOBAL_LIMITS_INVALID");
  }
  const { callsPerMinute, maxConcurrent, dailyCalls, dailyTokens } = limits;
  let starts: number[] = [];
  let day = "";
  let callsToday = 0;
  let tokensToday = 0;
  let active = 0;

  function observe(): { readonly ms: number; readonly today: string } | undefined {
    const now = clock.nowUtc();
    if (!isUtcTimestamp(now)) return undefined;
    const ms = Date.parse(now);
    const today = now.slice(0, 10);
    if (today !== day) {
      day = today;
      callsToday = 0;
      tokensToday = 0;
    }
    starts = starts.filter((t) => t > ms - WINDOW_MS);
    return { ms, today };
  }

  return ok({
    tryReserve(estimatedTokens: number): Result<GlobalAiReservation, "AI_GLOBAL_LIMIT_REACHED"> {
      if (!isCount(estimatedTokens)) return err("AI_GLOBAL_LIMIT_REACHED");
      const now = observe();
      if (now === undefined) return err("AI_GLOBAL_LIMIT_REACHED");
      if (
        active >= maxConcurrent ||
        starts.length >= callsPerMinute ||
        callsToday >= dailyCalls ||
        tokensToday + estimatedTokens > dailyTokens
      ) {
        return err("AI_GLOBAL_LIMIT_REACHED");
      }
      active++;
      starts.push(now.ms);
      callsToday++;
      tokensToday += estimatedTokens;
      const reservedDay = now.today;
      const reservedAt = now.ms;
      let settled = false;
      return ok({
        finish(usage?: LlmUsage): void {
          if (settled) return;
          settled = true;
          active--;
          if (usage !== undefined && reservedDay === day) {
            tokensToday = Math.max(0, tokensToday - estimatedTokens + usage.inputTokens + usage.outputTokens);
          }
        },
        cancel(): void {
          if (settled) return;
          settled = true;
          active--;
          if (reservedDay === day) {
            callsToday = Math.max(0, callsToday - 1);
            tokensToday = Math.max(0, tokensToday - estimatedTokens);
          }
          const index = starts.indexOf(reservedAt);
          if (index >= 0) starts.splice(index, 1);
        },
      });
    },
    usage(): GlobalAiUsage {
      observe();
      return { day, active, callsInLastMinute: starts.length, callsToday, tokensToday };
    },
  });
}
