import { SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_COOKIE_NAME } from "./constants";

/*
 * Demo_Session cookie (Requirement 14.1; design §6): HttpOnly, SameSite=Lax,
 * Path=/, Max-Age of 24 h, the longest configurable Session_TTL (refreshed on
 * page visits; the server-side TTL decides expiry and a stale cookie is cleared), and Secure in production only, so the
 * local HTTP build keeps working. The value is the 43-character base64url
 * session ID; it is never logged.
 */

/** Characters allowed in the cookie value: the base64url session ID grammar. */
const COOKIE_VALUE = /^[A-Za-z0-9_-]{1,128}$/;

/** `Set-Cookie` header value that stores `sessionId`. Throws on a value outside the base64url grammar. */
export function serializeSessionCookie(sessionId: string, secure: boolean): string {
  if (!COOKIE_VALUE.test(sessionId)) throw new TypeError("Session cookie value must be base64url");
  const parts = [
    `${SESSION_COOKIE_NAME}=${sessionId}`,
    "Path=/",
    `Max-Age=${String(SESSION_COOKIE_MAX_AGE_SECONDS)}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** `Set-Cookie` header value that removes the session cookie (after "Delete my data", Requirement 14.6). */
export function serializeClearedSessionCookie(secure: boolean): string {
  const parts = [`${SESSION_COOKIE_NAME}=`, "Path=/", "Max-Age=0", "HttpOnly", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * The session cookie value from a `Cookie` request header, or undefined.
 * Values outside the base64url grammar are ignored (they can name no session).
 * When the cookie appears more than once, the first occurrence wins.
 */
export function readSessionCookie(cookieHeader: string | null): string | undefined {
  if (cookieHeader === null || cookieHeader.length > 8192) return undefined;
  for (const pair of cookieHeader.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== SESSION_COOKIE_NAME) continue;
    const value = pair.slice(separator + 1).trim();
    return COOKIE_VALUE.test(value) ? value : undefined;
  }
  return undefined;
}
