import { NextResponse, type NextRequest } from "next/server";
import type { AppLogger } from "../logger";
import { API_PREFIX, INTERNAL_REQUEST_HEADERS, NONCE_HEADER, PROXY_TOKEN_HEADER, SESSION_HEADER } from "./constants";
import { checkDeclaredLength } from "./body";
import { errorResponse } from "./errors";
import { RESOURCE_CSP, applySecurityHeaders, buildPageCsp } from "./security-headers";
import { readSessionCookie, serializeClearedSessionCookie, serializeSessionCookie } from "./session-cookie";
import { resolveExistingSession, type SessionUseCases } from "./session";

/*
 * Request boundary logic of `src/proxy.ts` (Requirements 14.1, 14.9, 17.3,
 * 17.6; design §6, §8, §9). Kept apart from `proxy.ts` so tests can call it
 * with explicit dependencies.
 *
 * For every request:
 *   1. Delete incoming copies of the internal headers (session, proxy token,
 *      nonce, request CSP), so a client cannot inject them.
 *   2. Classify the path:
 *        asset - `/_next/…` or a last segment with a dot (public files)
 *        api   - `/api` and `/api/…`
 *        page  - everything else
 *   3. asset: security headers with the resource CSP; no session work.
 *   4. api: a declared Content-Length above 2 MB + 64 KB → 413
 *      PAYLOAD_TOO_LARGE before any session work.
 *   5. api and page: `resolveExistingSession` (touch the cookie's session;
 *      never create one) and forward a live session ID with the proxy token as
 *      request headers. Its cookie is rewritten on the response so the Max-Age
 *      slides with the TTL. Without a live session, pages render their empty
 *      state and set no cookie (a stale cookie on a page request is cleared),
 *      so anonymous visits never consume Max_Active_Sessions. Sessions are
 *      created only by the API routes that store data (`withApi`).
 *   6. page: a fresh nonce, the page CSP on the response and on the forwarded
 *      request (Next.js reads the nonce from there and adds it to its scripts).
 *
 * Rate limiting is done per route in `withApi`, where the endpoint kind
 * (general or explanation) is known.
 */

export type PathKind = "asset" | "api" | "page";

export function classifyPath(pathname: string): PathKind {
  if (pathname === "/api" || pathname.startsWith(API_PREFIX)) return "api";
  if (pathname.startsWith("/_next/")) return "asset";
  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  return lastSegment.includes(".") ? "asset" : "page";
}

export interface ProxyDeps {
  readonly useCases: Pick<SessionUseCases, "touchSession">;
  /** `Secure` cookie attribute (production, unless insecure HTTP cookies are explicitly enabled). */
  readonly secureCookies: boolean;
  /** Development mode: the page CSP allows 'unsafe-eval'. */
  readonly dev: boolean;
  /** Per-process token proving that SESSION_HEADER came from this proxy. */
  readonly proxyToken: string;
  /** A fresh random CSP nonce per page request. */
  readonly newNonce: () => string;
  readonly logger: AppLogger;
}

function withSecurityHeaders<R extends Response>(response: R, csp: string): R {
  applySecurityHeaders(response.headers, csp);
  return response;
}

/** Request headers without any client-supplied internal header. */
export function stripInternalHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of INTERNAL_REQUEST_HEADERS) headers.delete(name);
  return headers;
}

export async function handleProxyRequest(request: NextRequest, deps: ProxyDeps): Promise<Response> {
  const kind = classifyPath(request.nextUrl.pathname);
  const requestHeaders = stripInternalHeaders(request.headers);

  if (kind === "asset") {
    return withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }), RESOURCE_CSP);
  }

  if (kind === "api") {
    const declared = checkDeclaredLength(request.headers);
    if (!declared.ok) return withSecurityHeaders(errorResponse(declared.error), RESOURCE_CSP);
  }

  const session = await resolveExistingSession(deps.useCases, readSessionCookie(request.headers.get("cookie")));
  if (session.sessionId !== undefined) {
    requestHeaders.set(SESSION_HEADER, session.sessionId);
    requestHeaders.set(PROXY_TOKEN_HEADER, deps.proxyToken);
  }

  let csp = RESOURCE_CSP;
  if (kind === "page") {
    const nonce = deps.newNonce();
    csp = buildPageCsp(nonce, { dev: deps.dev });
    requestHeaders.set(NONCE_HEADER, nonce);
    requestHeaders.set("content-security-policy", csp);
  }

  const response = withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }), csp);
  if (session.sessionId !== undefined) {
    response.headers.append("Set-Cookie", serializeSessionCookie(session.sessionId, deps.secureCookies));
  } else if (session.staleCookie && kind === "page") {
    // API routes clear or replace a stale cookie themselves (`withApi`).
    response.headers.append("Set-Cookie", serializeClearedSessionCookie(deps.secureCookies));
  }
  if (kind === "api") response.headers.set("Cache-Control", "no-store");
  return response;
}

/** The response when the proxy itself fails: 500 INTERNAL_ERROR with security headers, no details. */
export function proxyFailureResponse(): Response {
  return withSecurityHeaders(errorResponse("INTERNAL_ERROR"), RESOURCE_CSP);
}
