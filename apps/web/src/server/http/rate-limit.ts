/*
 * In-memory token buckets for the HTTP_API (Requirement 17.4; design §9).
 *
 * Policies:
 *   - general:     60 requests per minute per Demo_Session (every API request)
 *   - explanation:  5 requests per minute per Demo_Session (explanation endpoint,
 *                  counted in addition to `general`)
 *   - anonymous:   300 requests per minute for the whole process, shared by
 *                  every API request that carries no live Demo_Session (key
 *                  ANONYMOUS_RATE_LIMIT_KEY)
 *   - sessionCreate: 30 new Demo_Sessions per minute for the whole process (key
 *                  SESSION_CREATE_RATE_LIMIT_KEY), so a client cannot fill
 *                  Max_Active_Sessions (100) in a burst
 *   - clientSessionCreate: 5 new Demo_Sessions per 10 minutes per client, keyed by
 *                  the hashed client address. Applied only behind trusted
 *                  reverse proxies (FISCALBRIDGE_TRUSTED_PROXY_HOPS ≥ 1,
 *                  `client-address.ts`); requests without a usable address
 *                  share one key
 *
 * Each bucket holds `capacity` tokens and refills continuously at `capacity`
 * tokens per `windowMs`. To keep the arithmetic exact, a bucket stores
 * "token-milliseconds": one request costs `windowMs` units and every elapsed
 * millisecond adds `capacity` units, capped at `capacity × windowMs`. All values
 * are safe integers.
 *
 * Keys are Demo_Session ID hashes (never raw session IDs), hashed client
 * addresses (never raw addresses) or the fixed process-wide keys. The map is bounded
 * (`maxKeys`): when it is full, buckets that have refilled completely are
 * dropped first (forgetting them changes nothing), then the least recently
 * used ones. Time comes from the injected `nowMs` (the Clock_Port in the
 * composition root). Single process only, like the In_Memory_Adapter.
 */

export type RateLimitPolicyName = "general" | "explanation" | "anonymous" | "sessionCreate" | "clientSessionCreate";

export interface RateLimitPolicy {
  /** Requests allowed in a burst and per window. */
  readonly capacity: number;
  /** Window length in milliseconds. */
  readonly windowMs: number;
}

export const RATE_LIMIT_POLICIES: Readonly<Record<RateLimitPolicyName, RateLimitPolicy>> = Object.freeze({
  general: Object.freeze({ capacity: 60, windowMs: 60_000 }),
  explanation: Object.freeze({ capacity: 5, windowMs: 60_000 }),
  anonymous: Object.freeze({ capacity: 300, windowMs: 60_000 }),
  sessionCreate: Object.freeze({ capacity: 30, windowMs: 60_000 }),
  clientSessionCreate: Object.freeze({ capacity: 5, windowMs: 600_000 }),
});
/** Process-wide key of the `anonymous` policy (requests without a live Demo_Session). */
export const ANONYMOUS_RATE_LIMIT_KEY = "process";
/** Process-wide key of the `sessionCreate` policy. */
export const SESSION_CREATE_RATE_LIMIT_KEY = "process";

/** Default bound on stored buckets (both policies together). */
export const DEFAULT_MAX_RATE_LIMIT_KEYS = 10_000;

export type RateLimitDecision =
  | { readonly allowed: true; readonly remaining: number }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export interface RateLimiter {
  /** Takes one token of `policy` for `key`; denied requests take nothing. */
  consume(key: string, policy: RateLimitPolicyName): RateLimitDecision;
  /** Stored bucket count (for tests and monitoring). */
  size(): number;
}

export interface RateLimiterOptions {
  /** Current time in epoch milliseconds. */
  readonly nowMs: () => number;
  /** Policy overrides; missing policies keep RATE_LIMIT_POLICIES. */
  readonly policies?: Readonly<Partial<Record<RateLimitPolicyName, RateLimitPolicy>>>;
  readonly maxKeys?: number;
}

interface Bucket {
  /** Stored token-milliseconds at `updatedMs`. */
  units: number;
  updatedMs: number;
}

function checkPolicy(policy: RateLimitPolicy): void {
  const { capacity, windowMs } = policy;
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError("Rate limit capacity and windowMs must be positive integers");
  }
  if (!Number.isSafeInteger(capacity * windowMs)) throw new RangeError("Rate limit capacity × windowMs must be a safe integer");
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const policies: Readonly<Record<RateLimitPolicyName, RateLimitPolicy>> = { ...RATE_LIMIT_POLICIES, ...options.policies };
  for (const policy of Object.values(policies)) checkPolicy(policy);
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_RATE_LIMIT_KEYS;
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw new RangeError("maxKeys must be a positive integer");
  /** Insertion order doubles as recency order: a used bucket is re-inserted. */
  const buckets = new Map<string, Bucket>();

  function now(): number {
    const value = options.nowMs();
    if (!Number.isSafeInteger(value)) throw new TypeError("nowMs() must return an integer epoch millisecond value");
    return value;
  }

  function refilled(bucket: Bucket, policy: RateLimitPolicy, at: number): number {
    const full = policy.capacity * policy.windowMs;
    // A clock that moves backward never adds tokens.
    const elapsed = Math.max(0, at - bucket.updatedMs);
    if (elapsed >= policy.windowMs) return full;
    return Math.min(full, bucket.units + elapsed * policy.capacity);
  }

  function policyOf(storageKey: string): RateLimitPolicy {
    const name = storageKey.slice(0, storageKey.indexOf(":")) as RateLimitPolicyName;
    return policies[name];
  }

  function evict(at: number): void {
    for (const [storageKey, bucket] of buckets) {
      if (buckets.size < maxKeys) return;
      const policy = policyOf(storageKey);
      if (refilled(bucket, policy, at) === policy.capacity * policy.windowMs) buckets.delete(storageKey);
    }
    while (buckets.size >= maxKeys) {
      const oldest = buckets.keys().next();
      if (oldest.done === true) return;
      buckets.delete(oldest.value);
    }
  }

  return Object.freeze({
    consume(key: string, policyName: RateLimitPolicyName): RateLimitDecision {
      const policy = policies[policyName];
      const at = now();
      const storageKey = `${policyName}:${key}`;
      let bucket = buckets.get(storageKey);
      if (bucket === undefined) {
        evict(at);
        bucket = { units: policy.capacity * policy.windowMs, updatedMs: at };
      } else {
        buckets.delete(storageKey);
      }
      bucket.units = refilled(bucket, policy, at);
      bucket.updatedMs = Math.max(bucket.updatedMs, at);
      buckets.set(storageKey, bucket);

      if (bucket.units < policy.windowMs) {
        const waitMs = Math.ceil((policy.windowMs - bucket.units) / policy.capacity);
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
      }
      bucket.units -= policy.windowMs;
      return { allowed: true, remaining: Math.floor(bucket.units / policy.windowMs) };
    },
    size(): number {
      return buckets.size;
    },
  });
}
