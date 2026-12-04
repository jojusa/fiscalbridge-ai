import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { MAX_REQUEST_BODY_BYTES, SESSION_COOKIE_NAME } from "./constants";
import { classifyPath, handleProxyRequest, type ProxyDeps } from "./proxy-core";
import { createHttpRuntime } from "./runtime";
import { RESOURCE_CSP } from "./security-headers";
import { setCookies, testContainer, type TestContainer } from "./test-support";

/*
 * Unit tests of the proxy logic (task 12.5). `NextResponse.next({ request })`
 * exposes the forwarded request headers as `x-middleware-request-<name>` and
 * lists them in `x-middleware-override-headers`; Next.js drops every request
 * header missing from that list.
 */

function depsFor(built: TestContainer): ProxyDeps & { readonly proxyToken: string } {
  const { container } = built;
  return {
    useCases: container.useCases,
    secureCookies: container.secureCookies,
    dev: !container.production,
    proxyToken: createHttpRuntime(container).proxyToken,
    newNonce: () => container.ids.sessionId(),
    logger: container.logger,
  };
}

function forwarded(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name}`);
}

function forwardedNames(response: Response): string[] {
  return (response.headers.get("x-middleware-override-headers") ?? "").split(",").filter((name) => name !== "");
}

function sessionCookieValue(response: Response): string | undefined {
  const cookie = setCookies(response.headers).find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
  return cookie?.slice(SESSION_COOKIE_NAME.length + 1).split(";", 1)[0];
}

function request(path: string, init: { headers?: Record<string, string>; method?: string } = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, init);
}

describe("classifyPath", () => {
  it.each([
    ["/", "page"],
    ["/dashboard", "page"],
    ["/matches/m-0123abcd", "page"],
    ["/api", "api"],
    ["/api/runs/abc", "api"],
    ["/api/file.json", "api"],
    ["/_next/static/chunks/app.js", "asset"],
    ["/samples/bank.csv", "asset"],
    ["/icon.svg", "asset"],
  ] as const)("%s → %s", (path, kind) => {
    expect(classifyPath(path)).toBe(kind);
  });
});

async function liveSession(built: TestContainer): Promise<string> {
  const created = await built.container.useCases.createSession();
  if (!created.ok) throw new Error(created.error);
  return created.value.sessionId;
}
function withCookie(sessionId: string): Record<string, string> {
  return { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` };
}
describe("handleProxyRequest", () => {
  it("renders a page request without cookie without creating a session, with CSP nonce and security headers", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const response = await handleProxyRequest(request("/"), deps);
    expect(setCookies(response.headers)).toEqual([]);
    expect(forwarded(response, "x-fb-session-id")).toBeNull();
    expect(forwarded(response, "x-fb-proxy-token")).toBeNull();
    expect(built.container.persistence.usage().activeSessions).toBe(0);
    const csp = response.headers.get("content-security-policy") ?? "";
    const nonce = forwarded(response, "x-nonce") ?? "";
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(csp).toContain(`'nonce-${nonce}'`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(forwarded(response, "content-security-policy")).toBe(csp);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });
  it("forwards a live session with the proxy token and refreshes its cookie", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const sessionId = await liveSession(built);
    const response = await handleProxyRequest(request("/dashboard", { headers: withCookie(sessionId) }), deps);
    const cookies = setCookies(response.headers);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toBe(`${SESSION_COOKIE_NAME}=${sessionId}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax`);
    expect(forwarded(response, "x-fb-session-id")).toBe(sessionId);
    expect(forwarded(response, "x-fb-proxy-token")).toBe(deps.proxyToken);
  });
  it("marks the cookie Secure in production", async () => {
    const built = testContainer({ env: { NODE_ENV: "production" } });
    const sessionId = await liveSession(built);
    const response = await handleProxyRequest(request("/", { headers: withCookie(sessionId) }), depsFor(built));
    expect(setCookies(response.headers)[0]).toMatch(/; HttpOnly; SameSite=Lax; Secure$/);
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-eval");
  });
  it("drops Secure only with FISCALBRIDGE_INSECURE_COOKIES=true and keeps the production CSP", async () => {
    const built = testContainer({ env: { NODE_ENV: "production", FISCALBRIDGE_INSECURE_COOKIES: "true" } });
    const sessionId = await liveSession(built);
    const response = await handleProxyRequest(request("/", { headers: withCookie(sessionId) }), depsFor(built));
    expect(setCookies(response.headers)[0]).toMatch(/; HttpOnly; SameSite=Lax$/);
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-eval");
  });
  it("uses a fresh nonce per page request", async () => {
    const deps = depsFor(testContainer());
    const first = await handleProxyRequest(request("/"), deps);
    const second = await handleProxyRequest(request("/"), deps);
    expect(forwarded(first, "x-nonce")).not.toBe(forwarded(second, "x-nonce"));
  });
  it("keeps an active session and clears an expired one without creating a replacement", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const sessionId = await liveSession(built);
    const again = await handleProxyRequest(request("/dashboard", { headers: withCookie(sessionId) }), deps);
    expect(forwarded(again, "x-fb-session-id")).toBe(sessionId);
    expect(sessionCookieValue(again)).toBe(sessionId);
    built.clock.advance({ hours: 25 });
    const expired = await handleProxyRequest(request("/dashboard", { headers: withCookie(sessionId) }), deps);
    expect(forwarded(expired, "x-fb-session-id")).toBeNull();
    expect(setCookies(expired.headers)).toEqual([`${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`]);
    expect(built.container.persistence.usage().activeSessions).toBe(0);
  });
  it("strips spoofed internal request headers", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const sessionId = await liveSession(built);
    const spoofed = {
      "x-fb-session-id": "attacker-chosen-session",
      "x-fb-proxy-token": "guessed-token",
      "x-nonce": "attacker-nonce",
      "content-security-policy": "script-src *",
    };
    const anonymous = await handleProxyRequest(request("/", { headers: spoofed }), deps);
    expect(forwarded(anonymous, "x-fb-session-id")).toBeNull();
    expect(forwarded(anonymous, "x-fb-proxy-token")).toBeNull();
    const page = await handleProxyRequest(request("/", { headers: { ...spoofed, ...withCookie(sessionId) } }), deps);
    expect(forwarded(page, "x-fb-session-id")).toBe(sessionId);
    expect(forwarded(page, "x-fb-proxy-token")).toBe(deps.proxyToken);
    expect(forwarded(page, "x-nonce")).not.toBe("attacker-nonce");
    expect(forwarded(page, "content-security-policy")).not.toBe("script-src *");
    const asset = await handleProxyRequest(request("/icon.svg", { headers: spoofed }), deps);
    for (const name of Object.keys(spoofed)) expect(forwardedNames(asset)).not.toContain(name);
  });
  it("serves assets with the resource CSP and no session work", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const sessionId = await liveSession(built);
    const asset = await handleProxyRequest(request("/_next/static/chunks/main.js", { headers: withCookie(sessionId) }), deps);
    expect(asset.headers.get("content-security-policy")).toBe(RESOURCE_CSP);
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
    expect(setCookies(asset.headers)).toEqual([]);
    expect(forwardedNames(asset)).not.toContain("x-fb-session-id");
  });
  it("forwards a live session to API routes with the resource CSP and no-store", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const sessionId = await liveSession(built);
    const response = await handleProxyRequest(request("/api/runs", { headers: withCookie(sessionId) }), deps);
    expect(forwarded(response, "x-fb-session-id")).toBe(sessionId);
    expect(response.headers.get("content-security-policy")).toBe(RESOURCE_CSP);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(forwarded(response, "x-nonce")).toBeNull();
  });
  it("leaves API requests without a live session to the route handler (no cookie written by the proxy)", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const response = await handleProxyRequest(request("/api/runs", { headers: withCookie("A".repeat(43)) }), deps);
    expect(response.status).toBe(200);
    expect(forwarded(response, "x-fb-session-id")).toBeNull();
    expect(setCookies(response.headers)).toEqual([]);
  });
  it("answers 413 for a declared API body over 2 MB + 64 KB before any session work", async () => {
    const built = testContainer();
    const deps = depsFor(built);
    const tooLarge = request("/api/imports", { method: "POST", headers: { "content-length": String(MAX_REQUEST_BODY_BYTES + 1) } });
    const response = await handleProxyRequest(tooLarge, deps);
    expect(response.status).toBe(413);
    expect(JSON.parse(await response.text())).toMatchObject({ error: { code: "PAYLOAD_TOO_LARGE" } });
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(setCookies(response.headers)).toEqual([]);
    expect(built.container.persistence.usage().activeSessions).toBe(0);
  });
  it("Regression FB-SEC-01: 1,000 anonymous page and API visits consume no Max_Active_Sessions slot", async () => {
    const built = testContainer({ maxActiveSessions: 1 });
    const deps = depsFor(built);
    for (let index = 0; index < 500; index += 1) {
      const page = await handleProxyRequest(request(index % 2 === 0 ? "/" : "/dashboard"), deps);
      expect(page.status).toBe(200);
      const api = await handleProxyRequest(request("/api/runs"), deps);
      expect(api.status).toBe(200);
    }
    expect(built.container.persistence.usage().activeSessions).toBe(0);
    // The only slot is still free for a user who stores data.
    expect((await built.container.useCases.createSession()).ok).toBe(true);
  });
});