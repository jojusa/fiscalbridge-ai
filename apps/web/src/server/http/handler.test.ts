import { describe, expect, it } from "vitest";
import { codeMessage } from "../../i18n/t";
import { MAX_REQUEST_BODY_BYTES, PROXY_TOKEN_HEADER, SESSION_COOKIE_NAME, SESSION_HEADER } from "./constants";
import { apiError, contractJson, viewJson, withApi, type ApiContext, type ApiDeps } from "./handler";
import { createHttpRuntime } from "./runtime";
import { RESOURCE_CSP } from "./security-headers";
import { sessionHash } from "./session";
import { setCookies, testContainer, type TestContainer } from "./test-support";

const NO_PARAMS = { params: Promise.resolve({}) };

function setup(options: Parameters<typeof testContainer>[0] = {}) {
  const built = testContainer(options);
  const deps: ApiDeps = { container: built.container, runtime: createHttpRuntime(built.container) };
  const seen: ApiContext<Record<string, never>>[] = [];
  const echo = (rateLimit?: "explanation", session?: "create") =>
    withApi(
      (context) => {
        seen.push(context);
        return Promise.resolve(viewJson({ ok: true }));
      },
      { deps: () => deps, ...(rateLimit === undefined ? {} : { rateLimit }), ...(session === undefined ? {} : { session }) },
    );
  return { built, deps, seen, echo };
}

async function newSession(built: TestContainer): Promise<string> {
  const created = await built.container.useCases.createSession();
  if (!created.ok) throw new Error(created.error);
  return created.value.sessionId;
}

function trusted(sessionId: string, token: string): Record<string, string> {
  return { [SESSION_HEADER]: sessionId, [PROXY_TOKEN_HEADER]: token };
}

describe("withApi session resolution", () => {
  it("uses the session forwarded by the proxy and sets no cookie", async () => {
    const { built, deps, seen, echo } = setup();
    const sessionId = await newSession(built);
    const response = await echo()(new Request("http://localhost/api/x", { headers: trusted(sessionId, deps.runtime.proxyToken) }), NO_PARAMS);
    expect(response.status).toBe(200);
    expect(seen[0]?.sessionId).toBe(sessionId);
    expect(seen[0]?.actor).toBe(sessionHash(sessionId));
    expect(setCookies(response.headers)).toEqual([]);
  });

  it("ignores a spoofed session header without the proxy token", async () => {
    const { built, seen, echo } = setup();
    const victim = await newSession(built);
    const response = await echo()(new Request("http://localhost/api/x", { headers: trusted(victim, "wrong-token") }), NO_PARAMS);
    expect(response.status).toBe(200);
    expect(seen[0]?.sessionId).not.toBe(victim);
    expect(seen[0]?.anonymous).toBe(true);
    expect(setCookies(response.headers)).toEqual([]);
    const created = await echo(undefined, "create")(new Request("http://localhost/api/x", { method: "POST", headers: trusted(victim, "wrong-token") }), NO_PARAMS);
    expect(seen[1]?.sessionId).not.toBe(victim);
    const cookie = setCookies(created.headers)[0] ?? "";
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=[A-Za-z0-9_-]{43}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax$`));
    expect(cookie).toContain(seen[1]?.sessionId ?? "missing");
  });
  it("runs requests without a live session anonymously: a fresh unstored ID, no cookie, no session slot", async () => {
    const { built, seen, echo } = setup({ maxActiveSessions: 1 });
    const handler = echo();
    for (let index = 0; index < 3; index += 1) {
      const response = await handler(new Request("http://localhost/api/x", { method: index === 0 ? "GET" : "POST" }), NO_PARAMS);
      expect(response.status).toBe(200);
      expect(setCookies(response.headers)).toEqual([]);
    }
    expect(seen.map((context) => context.anonymous)).toEqual([true, true, true]);
    expect(new Set(seen.map((context) => context.sessionId)).size).toBe(3);
    expect(built.container.persistence.usage().activeSessions).toBe(0);
  });
  it("clears a stale cookie on an anonymous request and replaces it on a creating request", async () => {
    const { seen, echo } = setup();
    const stale = { cookie: `${SESSION_COOKIE_NAME}=${"A".repeat(43)}` };
    const read = await echo()(new Request("http://localhost/api/x", { headers: stale }), NO_PARAMS);
    expect(setCookies(read.headers)).toEqual([`${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`]);
    const write = await echo(undefined, "create")(new Request("http://localhost/api/x", { method: "POST", headers: stale }), NO_PARAMS);
    expect(setCookies(write.headers)).toHaveLength(1);
    expect(setCookies(write.headers)[0]).toContain(`${SESSION_COOKIE_NAME}=${seen[1]?.sessionId ?? "missing"};`);
    expect(seen[1]?.anonymous).toBe(false);
  });

  it("falls back to the cookie when the proxy did not run", async () => {
    const { built, seen, echo } = setup();
    const sessionId = await newSession(built);
    const response = await echo()(new Request("http://localhost/api/x", { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` } }), NO_PARAMS);
    expect(seen[0]?.sessionId).toBe(sessionId);
    expect(setCookies(response.headers)).toEqual([]);
  });

  it("answers 503 CAPACITY_EXCEEDED when no session can be created", async () => {
    const { built, echo } = setup({ maxActiveSessions: 1 });
    await newSession(built);
    const response = await echo(undefined, "create")(new Request("http://localhost/api/x", { method: "POST" }), NO_PARAMS);
    expect(response.status).toBe(503);
    expect(JSON.parse(await response.text())).toEqual({ error: { code: "CAPACITY_EXCEEDED", message: codeMessage("CAPACITY_EXCEEDED") } });
  });
});

describe("withApi session creation limits (FB-SEC-01)", () => {
  it("sweeps sessions past the TTL once before answering CAPACITY_EXCEEDED", async () => {
    const { built, seen, echo } = setup({ maxActiveSessions: 1 });
    await newSession(built);
    built.clock.advance({ hours: 25 });
    const response = await echo(undefined, "create")(new Request("http://localhost/api/x", { method: "POST" }), NO_PARAMS);
    expect(response.status).toBe(200);
    expect(seen[0]?.anonymous).toBe(false);
    expect(built.container.persistence.usage().activeSessions).toBe(1);
  });
  it("creates at most 30 sessions per minute process-wide, then 429 with Retry-After", async () => {
    const { built, echo } = setup();
    const handler = echo(undefined, "create");
    const statuses: number[] = [];
    for (let index = 0; index < 31; index += 1) statuses.push((await handler(new Request("http://localhost/api/x", { method: "POST" }), NO_PARAMS)).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    const limited = await handler(new Request("http://localhost/api/x", { method: "POST" }), NO_PARAMS);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("2");
    expect(setCookies(limited.headers)).toEqual([]);
    expect(built.container.persistence.usage().activeSessions).toBe(30);
    built.clock.advance({ seconds: 2 });
    expect((await handler(new Request("http://localhost/api/x", { method: "POST" }), NO_PARAMS)).status).toBe(200);
  });
  it("limits anonymous requests to 300 per minute process-wide without touching session buckets", async () => {
    const { built, deps, echo } = setup();
    const sessionId = await newSession(built);
    const handler = echo();
    const statuses: number[] = [];
    for (let index = 0; index < 301; index += 1) statuses.push((await handler(new Request("http://localhost/api/x"), NO_PARAMS)).status);
    expect(statuses.slice(0, 300).every((status) => status === 200)).toBe(true);
    expect(statuses[300]).toBe(429);
    const withSession = await handler(new Request("http://localhost/api/x", { headers: trusted(sessionId, deps.runtime.proxyToken) }), NO_PARAMS);
    expect(withSession.status).toBe(200);
  });
});
describe("withApi session exhaustion mitigation (FB-CERT-01)", () => {
  const post = (headers: Record<string, string> = {}) => new Request("http://localhost/api/x", { method: "POST", headers });

  it("expires a session after the 30-minute default Session_TTL", async () => {
    const { built, seen, echo } = setup();
    const sessionId = await newSession(built);
    built.clock.advance({ minutes: 29 });
    await echo()(new Request("http://localhost/api/x", { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` } }), NO_PARAMS);
    expect(seen[0]?.anonymous).toBe(false);
    built.clock.advance({ minutes: 30 });
    const expired = await echo()(new Request("http://localhost/api/x", { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` } }), NO_PARAMS);
    expect(seen[1]?.anonymous).toBe(true);
    expect(setCookies(expired.headers)[0]).toContain("Max-Age=0");
    expect(built.container.persistence.usage().activeSessions).toBe(0);
  });

  it("honours FISCALBRIDGE_SESSION_TTL_MINUTES", async () => {
    const { built, seen, echo } = setup({ env: { FISCALBRIDGE_SESSION_TTL_MINUTES: "5" } });
    const sessionId = await newSession(built);
    built.clock.advance({ minutes: 5 });
    await echo()(new Request("http://localhost/api/x", { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` } }), NO_PARAMS);
    expect(seen[0]?.anonymous).toBe(true);
  });

  it("at capacity, reclaims the least recently active session idle past the protection window", async () => {
    const { built, seen, echo } = setup({ maxActiveSessions: 2 });
    const idle = await newSession(built);
    built.clock.advance({ minutes: 1 });
    const other = await newSession(built);
    built.clock.advance({ minutes: 10 }); // idle: 11 min, other: 10 min, both under the 30-minute TTL
    const response = await echo(undefined, "create")(post(), NO_PARAMS);
    expect(response.status).toBe(200);
    expect(seen[0]?.anonymous).toBe(false);
    expect(await built.container.persistence.sessions.get(idle)).toBeUndefined();
    expect(await built.container.persistence.sessions.get(other)).toBeDefined();
    expect(built.container.persistence.usage().activeSessions).toBe(2);
    expect((await built.container.persistence.audit.list(idle)).map((record) => record.outcomeCode)).toEqual(["CAPACITY_RECLAIMED"]);
    expect(built.lines.some((line) => line.includes("SESSION_CAPACITY_RECLAIMED"))).toBe(true);
  });

  it("never reclaims a session active within the protection window: 503 and existing data unchanged", async () => {
    const { built, echo } = setup({ maxActiveSessions: 2 });
    const first = await newSession(built);
    const second = await newSession(built);
    built.clock.advance({ minutes: 9 });
    const response = await echo(undefined, "create")(post(), NO_PARAMS);
    expect(response.status).toBe(503);
    expect(JSON.parse(await response.text())).toMatchObject({ error: { code: "CAPACITY_EXCEEDED" } });
    expect(await built.container.persistence.sessions.get(first)).toBeDefined();
    expect(await built.container.persistence.sessions.get(second)).toBeDefined();
    expect(setCookies(response.headers)).toEqual([]);
  });

  it("ignores X-Forwarded-For without a trusted proxy: rotating spoofed addresses do not escape the process-wide limit", async () => {
    const { built, echo } = setup();
    const handler = echo(undefined, "create");
    const statuses: number[] = [];
    for (let index = 0; index < 31; index += 1) statuses.push((await handler(post({ "x-forwarded-for": `203.0.113.${String(index)}` }), NO_PARAMS)).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    expect(built.container.persistence.usage().activeSessions).toBe(30);
  });

  it("with a trusted proxy, limits each client to 5 new sessions per 10 minutes; a left-side spoofed entry is the same client", async () => {
    const { built, echo } = setup({ env: { FISCALBRIDGE_TRUSTED_PROXY_HOPS: "1" } });
    const handler = echo(undefined, "create");
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await handler(post({ "x-forwarded-for": `198.51.100.${String(index)}, 203.0.113.7` }), NO_PARAMS)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect((await handler(post({ "x-forwarded-for": "203.0.113.8" }), NO_PARAMS)).status).toBe(200);
    expect(built.container.persistence.usage().activeSessions).toBe(6);
    built.clock.advance({ minutes: 2 });
    expect((await handler(post({ "x-forwarded-for": "203.0.113.7" }), NO_PARAMS)).status).toBe(200);
  });

  it("with a trusted proxy, requests without a usable client address share one bucket", async () => {
    const { echo } = setup({ env: { FISCALBRIDGE_TRUSTED_PROXY_HOPS: "1" } });
    const handler = echo(undefined, "create");
    const statuses: number[] = [];
    for (const value of [undefined, "bogus", "", "999.0.0.1", undefined, "nope"]) {
      statuses.push((await handler(post(value === undefined ? {} : { "x-forwarded-for": value }), NO_PARAMS)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe("withApi CSRF defence (FB-SEC-01)", () => {
  const crossSite: readonly (readonly [string, Record<string, string>])[] = [
    ["a foreign Origin", { origin: "https://evil.example" }],
    ["another port on the same host", { origin: "http://localhost:4000" }],
    ["Origin null", { origin: "null" }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site", origin: "http://localhost" }],
  ];
  it.each(crossSite)("rejects a state-changing request with %s before any session work", async (_label, headers) => {
    const { built, seen, echo } = setup();
    const sessionId = await newSession(built);
    const response = await echo(undefined, "create")(
      new Request("http://localhost/api/x", { method: "POST", headers: { ...headers, cookie: `${SESSION_COOKIE_NAME}=${sessionId}` } }),
      NO_PARAMS,
    );
    expect(response.status).toBe(403);
    expect(JSON.parse(await response.text())).toEqual({
      error: { code: "CROSS_SITE_REQUEST_REJECTED", message: codeMessage("CROSS_SITE_REQUEST_REJECTED") },
    });
    expect(response.headers.get("content-security-policy")).toBe(RESOURCE_CSP);
    expect(setCookies(response.headers)).toEqual([]);
    expect(seen).toEqual([]);
    expect(built.container.persistence.usage().activeSessions).toBe(1);
  });
  it.each([
    ["same-origin browser request", { origin: "http://localhost", "sec-fetch-site": "same-origin" }],
    ["Host header with port", { origin: "http://127.0.0.1:3210", host: "127.0.0.1:3210", "sec-fetch-site": "same-origin" }],
    ["non-browser client without Origin", {}],
  ] as const)("allows a %s", async (_label, headers) => {
    const { echo } = setup();
    const response = await echo(undefined, "create")(new Request("http://localhost/api/x", { method: "POST", headers }), NO_PARAMS);
    expect(response.status).toBe(200);
  });
  it("does not check safe methods (reads change no state)", async () => {
    const { echo } = setup();
    const response = await echo()(new Request("http://localhost/api/x", { headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }), NO_PARAMS);
    expect(response.status).toBe(200);
  });
});
describe("withApi limits and errors", () => {
  it("allows 60 requests per minute per session, then 429 with Retry-After", async () => {
    const { built, deps, echo } = setup();
    const sessionId = await newSession(built);
    const other = await newSession(built);
    const handler = echo();
    const call = (id: string) => handler(new Request("http://localhost/api/x", { headers: trusted(id, deps.runtime.proxyToken) }), NO_PARAMS);
    const statuses: number[] = [];
    for (let index = 0; index < 61; index += 1) statuses.push((await call(sessionId)).status);
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
    const limited = await call(sessionId);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
    expect(JSON.parse(await limited.text())).toEqual({ error: { code: "RATE_LIMIT_EXCEEDED", message: codeMessage("RATE_LIMIT_EXCEEDED") } });
    expect((await call(other)).status).toBe(200);
    built.clock.advance({ seconds: 1 });
    expect((await call(sessionId)).status).toBe(200);
  });

  it("allows 5 explanation requests per minute", async () => {
    const { built, deps, echo } = setup();
    const sessionId = await newSession(built);
    const handler = echo("explanation");
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await handler(new Request("http://localhost/api/x", { headers: trusted(sessionId, deps.runtime.proxyToken) }), NO_PARAMS)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("answers 413 for a declared body over the limit without calling the handler", async () => {
    const { built, deps, seen, echo } = setup();
    const sessionId = await newSession(built);
    const request = new Request("http://localhost/api/x", {
      method: "POST",
      body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1),
      headers: { ...trusted(sessionId, deps.runtime.proxyToken), "content-length": String(MAX_REQUEST_BODY_BYTES + 1) },
    });
    const response = await echo()(request, NO_PARAMS);
    expect(response.status).toBe(413);
    expect(seen).toEqual([]);
  });

  it("turns a thrown exception into 500 INTERNAL_ERROR without stack or message, logging only the code", async () => {
    const { built, deps } = setup();
    const sessionId = await newSession(built);
    const failing = withApi(
      () => {
        throw new Error("secret detail at /srv/app/src/thing.ts:12");
      },
      { deps: () => deps },
    );
    const response = await failing(new Request("http://localhost/api/x", { headers: trusted(sessionId, deps.runtime.proxyToken) }), NO_PARAMS);
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: { code: "INTERNAL_ERROR", message: codeMessage("INTERNAL_ERROR") } });
    expect(text).not.toMatch(/secret|thing\.ts|Error:/);
    const logged = built.lines.at(-1) ?? "";
    expect(JSON.parse(logged)).toMatchObject({ level: "error", action: "api_request", code: "INTERNAL_ERROR", actor: sessionHash(sessionId) });
    expect(logged).not.toContain("secret");
    expect(logged).not.toContain(sessionId);
  });

  it("sets no-store and the security headers on every response", async () => {
    const { built, deps, echo } = setup();
    const sessionId = await newSession(built);
    const response = await echo()(new Request("http://localhost/api/x", { headers: trusted(sessionId, deps.runtime.proxyToken) }), NO_PARAMS);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("content-security-policy")).toBe(RESOURCE_CSP);
  });

  it("passes route params to the handler", async () => {
    const { built, deps } = setup();
    const sessionId = await newSession(built);
    const handler = withApi<{ runId: string }>(({ params }) => Promise.resolve(viewJson(params)), { deps: () => deps });
    const response = await handler(new Request("http://localhost/api/runs/r1", { headers: trusted(sessionId, deps.runtime.proxyToken) }), {
      params: Promise.resolve({ runId: "r1" }),
    });
    expect(JSON.parse(await response.text())).toEqual({ runId: "r1" });
  });
});

describe("response helpers", () => {
  it("writes bigint values as exact base-10 strings", async () => {
    const response = viewJson({ minorUnits: 12345678901234567890n });
    expect(await response.text()).toBe('{"minorUnits":"12345678901234567890"}');
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it("answers 500 for a contract value that failed serialization", () => {
    expect(contractJson({ ok: false, issues: [{ path: "", code: "INVALID_TYPE", message: "x" }] }).status).toBe(500);
    expect(contractJson({ ok: true, value: "{}" }).status).toBe(200);
  });

  it("logs unmapped use case codes and answers 500", () => {
    const { built } = setup();
    expect(apiError("VERSION_CONFLICT", built.container.logger).status).toBe(409);
    expect(apiError("BRAND_NEW_CODE", built.container.logger).status).toBe(500);
    expect(JSON.parse(built.lines.at(-1) ?? "{}")).toMatchObject({ code: "UNMAPPED_ERROR_CODE", outcomeCode: "BRAND_NEW_CODE" });
  });
});
