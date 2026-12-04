import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { MAX_REQUEST_BODY_BYTES, SESSION_COOKIE_NAME } from "./constants";
import { RESOURCE_CSP, STATIC_SECURITY_HEADERS, applySecurityHeaders, buildPageCsp } from "./security-headers";
import { readSessionCookie, serializeSessionCookie } from "./session-cookie";

const NONCE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const SESSION = "s".repeat(43);

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values.join(" ")] as const;
    }),
  );
}

describe("page CSP", () => {
  it("allows scripts only with the nonce and forbids framing", () => {
    const csp = directives(buildPageCsp(NONCE, { dev: false }));
    expect(csp.get("script-src")).toBe(`'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    expect(csp.get("frame-ancestors")).toBe("'none'");
    expect(csp.get("object-src")).toBe("'none'");
    expect(csp.get("default-src")).toBe("'self'");
    expect(csp.get("base-uri")).toBe("'self'");
    expect(csp.get("form-action")).toBe("'self'");
    expect(buildPageCsp(NONCE, { dev: false })).not.toContain("unsafe-eval");
  });

  it("adds 'unsafe-eval' only in development", () => {
    expect(directives(buildPageCsp(NONCE, { dev: true })).get("script-src")).toContain("'unsafe-eval'");
  });

  it("rejects a malformed nonce", () => {
    expect(() => buildPageCsp("short", { dev: false })).toThrow(TypeError);
    expect(() => buildPageCsp(`${NONCE}'; script-src *`, { dev: false })).toThrow(TypeError);
  });
});

describe("security headers", () => {
  it("sets nosniff, Referrer-Policy and the CSP", () => {
    const headers = new Headers({ "X-Frame-Options": "SAMEORIGIN" });
    applySecurityHeaders(headers, RESOURCE_CSP);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("content-security-policy")).toBe(RESOURCE_CSP);
    expect(Object.keys(STATIC_SECURITY_HEADERS)).toContain("Permissions-Policy");
    expect(directives(RESOURCE_CSP).get("frame-ancestors")).toBe("'none'");
  });
});

describe("session cookie", () => {
  it("is HttpOnly, SameSite=Lax, Path=/ with a 24 h Max-Age, and Secure only in production", () => {
    expect(serializeSessionCookie(SESSION, false)).toBe(`${SESSION_COOKIE_NAME}=${SESSION}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax`);
    expect(serializeSessionCookie(SESSION, true)).toBe(`${SESSION_COOKIE_NAME}=${SESSION}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax; Secure`);
    expect(() => serializeSessionCookie("bad value;", false)).toThrow(TypeError);
  });

  it("reads the cookie value and ignores malformed values", () => {
    expect(readSessionCookie(`theme=dark; ${SESSION_COOKIE_NAME}=${SESSION}`)).toBe(SESSION);
    expect(readSessionCookie(`${SESSION_COOKIE_NAME}=a%20b`)).toBeUndefined();
    expect(readSessionCookie("other=1")).toBeUndefined();
    expect(readSessionCookie(null)).toBeUndefined();
  });
});

describe("next.config", () => {
  it("buffers proxied request bodies up to one byte over the API body limit", () => {
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(MAX_REQUEST_BODY_BYTES + 1);
  });

  // FB-PACK-PORT-01 (owner decision): the app uses no `next/image`, so the image optimizer is off. The
  // Docker image then ships without `sharp` and its LGPL-3.0 libvips binary.
  it("turns the image optimizer off, because no screen uses next/image", () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });
  // Regression FB-CERT-01: even with `unoptimized`, Next.js 16 builds its image cache and eagerly
  // runs `mkdir .next/cache/images` unless the disk cache size is 0. On the read-only root file
  // system of the container that logged an unhandledRejection (ENOENT) at startup.
  it("disables the image disk cache, so the server never writes .next/cache on a read-only file system", () => {
    expect(nextConfig.images?.maximumDiskCacheSize).toBe(0);
  });
});
