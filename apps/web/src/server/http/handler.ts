import "server-only";

import type { ValidationResult } from "@fiscalbridge/financial-contracts";
import { getAppContainer, type AppContainer } from "../composition";
import { checkDeclaredLength } from "./body";
import { clientRateLimitKey } from "./client-address";
import { errorResponse, resolveErrorCode } from "./errors";
import { isSameOriginRequest } from "./csrf";
import { ANONYMOUS_RATE_LIMIT_KEY, SESSION_CREATE_RATE_LIMIT_KEY, type RateLimitPolicyName } from "./rate-limit";
import { getHttpRuntime, type HttpRuntime } from "./runtime";
import { RESOURCE_CSP, applySecurityHeaders } from "./security-headers";
import { readSessionCookie, serializeClearedSessionCookie, serializeSessionCookie } from "./session-cookie";
import { createNewSession, readTrustedSession, resolveExistingSession, sessionHash } from "./session";

/*
 * Route handler wrapper of the HTTP_API (Requirements 14.1, 14.3, 14.9,
 * 17.2, 17.3, 17.4; design §9).
 *
 *   export const POST = withApi(async ({ request, sessionId, useCases, params }) => …, { rateLimit: "explanation" });
 *
 * In order:
 *   1. CSRF: a state-changing request (not GET, HEAD or OPTIONS) whose
 *      `Origin` or `Sec-Fetch-Site` shows another site → 403
 *      CROSS_SITE_REQUEST_REJECTED (`csrf.ts`). Then a declared
 *      Content-Length above 2 MB + 64 KB → 413 PAYLOAD_TOO_LARGE (streamed
 *      bodies are bounded by `readJsonBody` / `readMultipartForm`). Both run
 *      before any session work.
 *   2. Demo_Session: the ID forwarded by the proxy (proven by the proxy
 *      token), else the cookie's live session. Without one:
 *        - `session: "create"` (routes that store data): behind trusted
 *          proxies the per-client `clientSessionCreate` limit (5 per 10 min,
 *          `client-address.ts`), then the process-wide `sessionCreate` limit
 *          (30/min) → 429; then a new session, its cookie on the response. At
 *          Max_Active_Sessions, `recoverCapacity` runs once (TTL sweep, else
 *          reclaim one session idle past the protection window); still full →
 *          503 CAPACITY_EXCEEDED.
 *        - otherwise: the request is anonymous. The handler gets a fresh
 *          random session ID that is never stored, so every lookup answers
 *          empty or the uniform 404 and nothing is written; `anonymous` is
 *          true. A stale cookie is cleared.
 *   3. Rate limits: `general` (60/min) keyed by the session ID hash, plus
 *      `explanation` (5/min) when requested; anonymous requests share the
 *      process-wide `anonymous` policy (300/min) → 429 RATE_LIMIT_EXCEEDED
 *      with Retry-After.
 *   4. The handler. A thrown exception becomes 500 INTERNAL_ERROR with no
 *      stack trace or message; only the code is logged.
 *   5. Every response: `Cache-Control: no-store` and the security headers.
 *//** Route segment parameters as Next.js 16 passes them (a promise). */
export interface RouteContext<P> {
  readonly params: Promise<P>;
}

export interface ApiContext<P> {
  readonly request: Request;
  /** Validated, live Demo_Session ID. Never log it; log `actor` instead. */
  readonly sessionId: string;
  /** Demo_Session ID hash (Audit_Log actor). */
  readonly actor: string;
  /**
   * True when the request has no live Demo_Session: `sessionId` is a fresh
   * random ID that names no stored session. Handlers must not write for it.
   */
  readonly anonymous: boolean;
  readonly params: P;
  readonly useCases: AppContainer["useCases"];
  readonly container: AppContainer;
}

export type ApiHandler<P> = (context: ApiContext<P>) => Promise<Response>;

export interface ApiDeps {
  readonly container: AppContainer;
  readonly runtime: HttpRuntime;
}

export interface WithApiOptions {
  /** Extra rate-limit policy on top of `general` (explanation endpoints). Default: none. */
  readonly rateLimit?: Extract<RateLimitPolicyName, "explanation">;
  /**
   * `create`: a request without a live session gets a new one (routes that
   * store data). `existing` (default): such a request runs anonymously.
   */
  readonly session?: "create" | "existing";
  /** Dependency source; defaults to the process container and HTTP runtime. */
  readonly deps?: () => ApiDeps;
}

function defaultDeps(): ApiDeps {
  return { container: getAppContainer(), runtime: getHttpRuntime() };
}

/** A copy of `response` with the API headers (and the session cookie when one was created). */
function finalize(response: Response, setCookie: string | undefined): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  applySecurityHeaders(headers, RESOURCE_CSP);
  if (setCookie !== undefined) headers.append("Set-Cookie", setCookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function withApi<P = Record<string, never>>(
  handler: ApiHandler<P>,
  options: WithApiOptions = {},
): (request: Request, routeContext: RouteContext<P>) => Promise<Response> {
  return async (request, routeContext) => {
    let deps: ApiDeps | undefined;
    let setCookie: string | undefined;
    let actor: string | undefined;
    try {
      deps = (options.deps ?? defaultDeps)();
      const { container, runtime } = deps;
      if (!isSameOriginRequest(request)) {
        container.logger.log({ level: "warn", action: "api_request", code: "CROSS_SITE_REQUEST_REJECTED" });
        return finalize(errorResponse("CROSS_SITE_REQUEST_REJECTED"), undefined);
      }
      // Before any session work, so an oversized upload never creates a session.
      const declared = checkDeclaredLength(request.headers);
      if (!declared.ok) return finalize(errorResponse(declared.error), undefined);
      let sessionId = readTrustedSession(request.headers, runtime.proxyToken);
      let anonymous = false;
      if (sessionId === undefined) {
        const existing = await resolveExistingSession(container.useCases, readSessionCookie(request.headers.get("cookie")));
        sessionId = existing.sessionId;
        if (sessionId === undefined && options.session === "create") {
          // Per client first (only behind trusted proxies), so one client cannot spend the process-wide budget.
          const client = clientRateLimitKey(request.headers, container.sessionPolicy.trustedProxyHops);
          const perClient = client === undefined ? undefined : runtime.limiter.consume(client, "clientSessionCreate");
          const allowed = perClient !== undefined && !perClient.allowed ? perClient : runtime.limiter.consume(SESSION_CREATE_RATE_LIMIT_KEY, "sessionCreate");
          if (!allowed.allowed) {
            container.logger.log({ level: "warn", action: "create_session", code: "RATE_LIMIT_EXCEEDED" });
            return finalize(errorResponse("RATE_LIMIT_EXCEEDED", { retryAfterSeconds: allowed.retryAfterSeconds }), undefined);
          }
          const created = await createNewSession(container.useCases, () => container.recoverCapacity());
          if (!created.ok) {
            container.logger.log({ level: "warn", action: "create_session", code: created.error });
            return finalize(errorResponse(created.error), undefined);
          }
          sessionId = created.value;
          setCookie = serializeSessionCookie(sessionId, container.secureCookies);
        } else if (sessionId === undefined) {
          anonymous = true;
          // Never stored: lookups find nothing and the ID is dropped after the request.
          sessionId = container.ids.sessionId();
          if (existing.staleCookie) setCookie = serializeClearedSessionCookie(container.secureCookies);
        }
      }
      actor = sessionHash(sessionId);
      const policies: readonly (readonly [string, RateLimitPolicyName])[] = anonymous
        ? [[ANONYMOUS_RATE_LIMIT_KEY, "anonymous"]]
        : [[actor, "general"], ...(options.rateLimit === undefined ? [] : [[actor, options.rateLimit] as const])];
      for (const [key, policy] of policies) {
        const decision = runtime.limiter.consume(key, policy);
        if (!decision.allowed) {
          return finalize(errorResponse("RATE_LIMIT_EXCEEDED", { retryAfterSeconds: decision.retryAfterSeconds }), setCookie);
        }
      }
      const params = await routeContext.params;
      const response = await handler({ request, sessionId, actor, anonymous, params, useCases: container.useCases, container });
      return finalize(response, setCookie);
    } catch {
      try {
        deps?.container.logger.log({ level: "error", action: "api_request", code: "INTERNAL_ERROR", ...(actor === undefined ? {} : { actor }) });
      } catch {
        // Never let logging replace the 500 response.
      }
      return finalize(errorResponse("INTERNAL_ERROR"), setCookie);
    }
  };
}

/**
 * The error response for a use case error code. Unknown codes answer 500
 * INTERNAL_ERROR and are logged with the original code as outcome.
 */
export function apiError(code: string, logger?: AppContainer["logger"], actor?: string): Response {
  const resolved = resolveErrorCode(code);
  if (!resolved.known) {
    logger?.log({ level: "error", action: "api_request", code: "UNMAPPED_ERROR_CODE", outcomeCode: code, ...(actor === undefined ? {} : { actor }) });
  }
  return errorResponse(code);
}

/**
 * JSON response for a Contracts value serialized with `serializeContract`
 * (bigint Minor_Units become base-10 strings, Requirement 4.2):
 *
 *   return contractJson(serializeContract(ReconciliationResultSchema, result));
 *
 * A value that breaks its schema is a server bug → 500 INTERNAL_ERROR.
 */
export function contractJson(serialized: ValidationResult<string>, init: ResponseInit = {}): Response {
  if (!serialized.ok) return errorResponse("INTERNAL_ERROR");
  return jsonText(serialized.value, init);
}

/**
 * JSON response for a view without a Contracts schema. Any bigint is written
 * as its exact base-10 string (never through `number`).
 */
export function viewJson(value: unknown, init: ResponseInit = {}): Response {
  const text = JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString(10) : item));
  return jsonText(text, init);
}

function jsonText(text: string, init: ResponseInit): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(text, { ...init, headers });
}
