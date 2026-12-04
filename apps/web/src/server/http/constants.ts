/*
 * Constants of the HTTP request boundary (design §6, §9; Requirements 14.1,
 * 17.3, 17.4). No imports, so `next.config.ts`, `src/proxy.ts` and tests can
 * share them without pulling server modules.
 */

/** Name of the Demo_Session cookie. Its value is the session ID and is never logged. */
export const SESSION_COOKIE_NAME = "fb_session";

/** Cookie lifetime in seconds: the 24 h Session_TTL, refreshed on every request (sliding). */
export const SESSION_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Internal request headers set by the proxy for the route handlers and server
 * components. The proxy deletes any incoming copy first, and readers trust the
 * session header only together with the per-process proxy token.
 */
export const SESSION_HEADER = "x-fb-session-id";
export const PROXY_TOKEN_HEADER = "x-fb-proxy-token";
/** Per-request CSP nonce (Next.js also reads it from the request CSP header). */
export const NONCE_HEADER = "x-nonce";

/** Every internal request header the proxy strips from incoming requests. */
export const INTERNAL_REQUEST_HEADERS: readonly string[] = Object.freeze([
  SESSION_HEADER,
  PROXY_TOKEN_HEADER,
  NONCE_HEADER,
  "content-security-policy",
]);

/** Largest accepted request body: 2 MB plus 64 KB (Requirement 17.3). */
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024 + 64 * 1024;

/** Prefix of every HTTP_API route. */
export const API_PREFIX = "/api/";
