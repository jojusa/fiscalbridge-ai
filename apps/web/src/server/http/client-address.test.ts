import { sha256Hex } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { MAX_FORWARDED_FOR_LENGTH, UNIDENTIFIED_CLIENT_KEY, clientRateLimitKey } from "./client-address";

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

describe("clientRateLimitKey (Requirement 14.11; FB-CERT-01)", () => {
  it("returns no key without a trusted proxy, whatever the forwarding headers claim", () => {
    const spoofed = headers({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.8", forwarded: "for=203.0.113.9", "cf-connecting-ip": "203.0.113.10" });
    expect(clientRateLimitKey(spoofed, 0)).toBeUndefined();
  });

  it("takes the address the outermost trusted proxy appended (rightmost minus hops), hashed", () => {
    expect(clientRateLimitKey(headers({ "x-forwarded-for": "203.0.113.7" }), 1)).toBe(sha256Hex("client:203.0.113.7"));
    // A client-supplied entry on the left cannot change the key.
    expect(clientRateLimitKey(headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" }), 1)).toBe(sha256Hex("client:203.0.113.7"));
    expect(clientRateLimitKey(headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.7, 198.51.100.2" }), 2)).toBe(sha256Hex("client:203.0.113.7"));
  });
  it("keys an IPv6 client by its /64 network, so rotating the host part does not evade the per-client limit", () => {
    const key = (value: string) => clientRateLimitKey(headers({ "x-forwarded-for": value }), 1);
    expect(key("2001:DB8::1")).toBe(sha256Hex("client:v6:2001:0db8:0000:0000"));
    expect(key("2001:db8:0:0:ffff:ffff:ffff:ffff")).toBe(key("2001:db8::1"));
    expect(key("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe(key("2001:db8::1"));
    expect(key("2001:db8:0:1::1")).not.toBe(key("2001:db8::1"));
    expect(key("2001:db8:1::1")).not.toBe(key("2001:db8::1"));
    expect(key("::1")).toBe(sha256Hex("client:v6:0000:0000:0000:0000"));
  });
  it("treats an IPv4-mapped IPv6 address as the IPv4 address it carries", () => {
    const key = (value: string) => clientRateLimitKey(headers({ "x-forwarded-for": value }), 1);
    expect(key("::ffff:203.0.113.7")).toBe(sha256Hex("client:203.0.113.7"));
    expect(key("::FFFF:cb00:7107")).toBe(sha256Hex("client:203.0.113.7"));
    // Other embedded-IPv4 forms are ordinary IPv6 addresses (here ::203.0.113.7 is inside ::/64).
    expect(key("::203.0.113.7")).toBe(sha256Hex("client:v6:0000:0000:0000:0000"));
  });
  it("sends an IPv6 address with a zone identifier to the shared unidentified bucket", () => {
    expect(clientRateLimitKey(headers({ "x-forwarded-for": "fe80::1%eth0" }), 1)).toBe(UNIDENTIFIED_CLIENT_KEY);
  });

  it("ignores X-Real-IP, Forwarded and CDN headers even with a trusted proxy", () => {
    expect(clientRateLimitKey(headers({ "x-real-ip": "203.0.113.8" }), 1)).toBe(UNIDENTIFIED_CLIENT_KEY);
  });

  it("puts requests whose client cannot be identified into one shared bucket", () => {
    for (const value of ["", "not-an-ip", "203.0.113.7:8080", "999.1.1.1", " , ", "a".repeat(MAX_FORWARDED_FOR_LENGTH + 1)]) {
      expect(clientRateLimitKey(headers({ "x-forwarded-for": value }), 1)).toBe(UNIDENTIFIED_CLIENT_KEY);
    }
    expect(clientRateLimitKey(headers({}), 1)).toBe(UNIDENTIFIED_CLIENT_KEY);
    // Fewer entries than trusted hops: the chain did not run as configured.
    expect(clientRateLimitKey(headers({ "x-forwarded-for": "203.0.113.7" }), 2)).toBe(UNIDENTIFIED_CLIENT_KEY);
  });
});
