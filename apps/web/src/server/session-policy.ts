/*
 * Demo_Session availability policy of the Web_App (Requirements 14.5, 14.10,
 * 14.11; FB-CERT-01). Read once by the composition root from the variables
 * below (all listed in `.env.example`). An invalid value falls back to its
 * default and is reported as a code; the value itself is never logged.
 *
 *   FISCALBRIDGE_SESSION_TTL_MINUTES           Session_TTL: inactivity after which
 *                                              a session and its data are erased.
 *                                              Default 30, range 5..1440.
 *   FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES  Activity protection window: when
 *                                              Max_Active_Sessions is reached, only
 *                                              a session idle at least this long
 *                                              may be reclaimed. Default 10, range
 *                                              1..1440, never above the TTL.
 *   FISCALBRIDGE_TRUSTED_PROXY_HOPS            Reverse proxies in front of the app
 *                                              that append to X-Forwarded-For.
 *                                              Default 0: no forwarding header is
 *                                              trusted and per-client limits are
 *                                              off. Range 0..5.
 */

export const SESSION_POLICY_ENV_KEYS = [
  "FISCALBRIDGE_SESSION_TTL_MINUTES",
  "FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES",
  "FISCALBRIDGE_TRUSTED_PROXY_HOPS",
] as const;

export const DEFAULT_SESSION_TTL_MINUTES = 30;
export const MIN_SESSION_TTL_MINUTES = 5;
export const MAX_SESSION_TTL_MINUTES = 1440;
export const DEFAULT_SESSION_ACTIVE_GRACE_MINUTES = 10;
export const MAX_TRUSTED_PROXY_HOPS = 5;

const MINUTE_MS = 60_000;

export interface SessionPolicy {
  /** Session_TTL in milliseconds. */
  readonly ttlMs: number;
  /** Activity protection window in milliseconds (≤ ttlMs). */
  readonly activeGraceMs: number;
  /** Trusted reverse proxies appending to X-Forwarded-For; 0 trusts no forwarding header. */
  readonly trustedProxyHops: number;
}

export type SessionPolicyInvalidCode = "SESSION_TTL_INVALID" | "SESSION_ACTIVE_GRACE_INVALID" | "TRUSTED_PROXY_HOPS_INVALID";

export interface SessionPolicyRead {
  readonly policy: SessionPolicy;
  readonly invalid: readonly SessionPolicyInvalidCode[];
}

type PolicyEnv = Readonly<Partial<Record<(typeof SESSION_POLICY_ENV_KEYS)[number], string | undefined>>>;

const DECIMAL = /^[0-9]{1,4}$/;

/** Strict decimal integer in [min, max]; undefined when absent or blank; null when invalid. */
function readInteger(raw: string | undefined, min: number, max: number): number | undefined | null {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (text === "") return undefined;
  if (!DECIMAL.test(text)) return null;
  const value = Number.parseInt(text, 10);
  return value >= min && value <= max ? value : null;
}

export function readSessionPolicy(env: PolicyEnv): SessionPolicyRead {
  const invalid: SessionPolicyInvalidCode[] = [];

  const ttl = readInteger(env.FISCALBRIDGE_SESSION_TTL_MINUTES, MIN_SESSION_TTL_MINUTES, MAX_SESSION_TTL_MINUTES);
  if (ttl === null) invalid.push("SESSION_TTL_INVALID");
  const ttlMinutes = ttl ?? DEFAULT_SESSION_TTL_MINUTES;

  const grace = readInteger(env.FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES, 1, MAX_SESSION_TTL_MINUTES);
  let graceMinutes = grace ?? DEFAULT_SESSION_ACTIVE_GRACE_MINUTES;
  if (grace === null) invalid.push("SESSION_ACTIVE_GRACE_INVALID");
  if (graceMinutes > ttlMinutes) {
    // An explicit value above the TTL is a configuration mistake; the default is simply clamped.
    if (grace !== null && grace !== undefined) invalid.push("SESSION_ACTIVE_GRACE_INVALID");
    graceMinutes = ttlMinutes;
  }

  const hops = readInteger(env.FISCALBRIDGE_TRUSTED_PROXY_HOPS, 0, MAX_TRUSTED_PROXY_HOPS);
  if (hops === null) invalid.push("TRUSTED_PROXY_HOPS_INVALID");

  return {
    policy: Object.freeze({ ttlMs: ttlMinutes * MINUTE_MS, activeGraceMs: graceMinutes * MINUTE_MS, trustedProxyHops: hops ?? 0 }),
    invalid: Object.freeze(invalid),
  };
}
