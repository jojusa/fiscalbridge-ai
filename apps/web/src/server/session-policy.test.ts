import { describe, expect, it } from "vitest";
import {
  DEFAULT_SESSION_ACTIVE_GRACE_MINUTES,
  DEFAULT_SESSION_TTL_MINUTES,
  SESSION_POLICY_ENV_KEYS,
  readSessionPolicy,
} from "./session-policy";

const MINUTE_MS = 60_000;

describe("readSessionPolicy (Requirements 14.5, 14.10, 14.11; FB-CERT-01)", () => {
  it("defaults to a 30-minute Session_TTL, a 10-minute activity protection window and no trusted proxy", () => {
    expect(DEFAULT_SESSION_TTL_MINUTES).toBe(30);
    expect(DEFAULT_SESSION_ACTIVE_GRACE_MINUTES).toBe(10);
    expect(readSessionPolicy({})).toEqual({
      policy: { ttlMs: 30 * MINUTE_MS, activeGraceMs: 10 * MINUTE_MS, trustedProxyHops: 0 },
      invalid: [],
    });
  });

  it("reads explicit values", () => {
    expect(
      readSessionPolicy({
        FISCALBRIDGE_SESSION_TTL_MINUTES: "15",
        FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES: " 5 ",
        FISCALBRIDGE_TRUSTED_PROXY_HOPS: "1",
      }),
    ).toEqual({ policy: { ttlMs: 15 * MINUTE_MS, activeGraceMs: 5 * MINUTE_MS, trustedProxyHops: 1 }, invalid: [] });
  });

  it("accepts the range bounds: TTL 5 to 1440 minutes, protection 1 minute to the TTL, 0 to 5 proxy hops", () => {
    expect(readSessionPolicy({ FISCALBRIDGE_SESSION_TTL_MINUTES: "5", FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES: "1" }).policy).toMatchObject({
      ttlMs: 5 * MINUTE_MS,
      activeGraceMs: MINUTE_MS,
    });
    expect(readSessionPolicy({ FISCALBRIDGE_SESSION_TTL_MINUTES: "1440", FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES: "1440", FISCALBRIDGE_TRUSTED_PROXY_HOPS: "5" }).policy).toEqual({
      ttlMs: 1440 * MINUTE_MS,
      activeGraceMs: 1440 * MINUTE_MS,
      trustedProxyHops: 5,
    });
  });

  it("falls back to the default and reports a code for every invalid value", () => {
    for (const bad of ["0", "4", "1441", "-1", "1e3", "30.5", "abc", "0x1e"]) {
      const read = readSessionPolicy({ FISCALBRIDGE_SESSION_TTL_MINUTES: bad });
      expect(read.policy.ttlMs).toBe(30 * MINUTE_MS);
      expect(read.invalid).toEqual(["SESSION_TTL_INVALID"]);
    }
    expect(readSessionPolicy({ FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES: "0" }).invalid).toEqual(["SESSION_ACTIVE_GRACE_INVALID"]);
    expect(readSessionPolicy({ FISCALBRIDGE_TRUSTED_PROXY_HOPS: "6" })).toEqual({
      policy: { ttlMs: 30 * MINUTE_MS, activeGraceMs: 10 * MINUTE_MS, trustedProxyHops: 0 },
      invalid: ["TRUSTED_PROXY_HOPS_INVALID"],
    });
  });

  it("never lets the protection window exceed the Session_TTL", () => {
    const read = readSessionPolicy({ FISCALBRIDGE_SESSION_TTL_MINUTES: "8", FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES: "20" });
    expect(read.policy).toMatchObject({ ttlMs: 8 * MINUTE_MS, activeGraceMs: 8 * MINUTE_MS });
    expect(read.invalid).toEqual(["SESSION_ACTIVE_GRACE_INVALID"]);
  });

  it("names exactly the three variables it reads", () => {
    expect([...SESSION_POLICY_ENV_KEYS]).toEqual([
      "FISCALBRIDGE_SESSION_TTL_MINUTES",
      "FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES",
      "FISCALBRIDGE_TRUSTED_PROXY_HOPS",
    ]);
  });
});
