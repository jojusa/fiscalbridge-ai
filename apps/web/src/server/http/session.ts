import { err, ok, sha256Hex, type Result } from "@fiscalbridge/financial-contracts";
import type { AppUseCases } from "../composition";
import { PROXY_TOKEN_HEADER, SESSION_HEADER } from "./constants";

/*
 * Demo_Session resolution at the request boundary (Requirement 14.1; design §6).
 *
 * Sessions are created lazily (FB-SEC-01): a request without a live session
 * gets one only when it stores data (`withApi` option `session: "create"`,
 * used by POST /api/demo and POST /api/imports). Page visits and every other
 * API request only look up an existing session, so anonymous visitors, bots
 * and read-only requests never consume Max_Active_Sessions.
 *
 * `resolveExistingSession` turns the cookie value (if any) into a live session:
 *   - valid, active cookie       → the same session, activity touched
 *   - absent                     → no session
 *   - malformed, unknown         → no session, `staleCookie` (the cookie should be cleared)
 *   - expired                    → `touchSession` erases the old data; no session, `staleCookie`
 *
 * `createNewSession` creates one; at Max_Active_Sessions it runs the capacity
 * recovery once (a Session_TTL sweep, else reclaiming one session idle past the
 * activity protection window, Requirement 14.10) and tries again before
 * answering CAPACITY_EXCEEDED.
 *
 * The proxy forwards a live session ID to the app in the SESSION_HEADER
 * request header together with the per-process proxy token.
 * `readTrustedSession` accepts the header only when the token matches, so a
 * client that sends its own SESSION_HEADER on a path the proxy did not handle
 * still cannot pick a session.
 */
export type SessionUseCases = Pick<AppUseCases, "createSession" | "touchSession">;
export interface EnsuredSession {
  readonly sessionId: string;
  /** True when a new session was created (the cookie must be (re)written). */
  readonly created: boolean;
}
export interface ExistingSession {
  /** The live session, or undefined when the request has none. */
  readonly sessionId: string | undefined;
  /** True when a cookie was sent but names no live session (clear it). */
  readonly staleCookie: boolean;
}
/** Creation attempts on a session ID collision (256-bit IDs: practically never more than one). */
const MAX_CREATE_ATTEMPTS = 3;
export async function resolveExistingSession(useCases: Pick<SessionUseCases, "touchSession">, cookieValue: string | undefined): Promise<ExistingSession> {
  if (cookieValue === undefined) return { sessionId: undefined, staleCookie: false };
  const touched = await useCases.touchSession(cookieValue);
  // SESSION_ID_INVALID, SESSION_NOT_FOUND, SESSION_EXPIRED: no live session.
  return touched.ok ? { sessionId: touched.value.sessionId, staleCookie: false } : { sessionId: undefined, staleCookie: true };
}
export async function createNewSession(
  useCases: Pick<SessionUseCases, "createSession">,
  sweepExpired?: () => Promise<void>,
): Promise<Result<string, "CAPACITY_EXCEEDED">> {
  let swept = sweepExpired === undefined;
  for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
    const created = await useCases.createSession();
    if (created.ok) return ok(created.value.sessionId);
    if (created.error === "CAPACITY_EXCEEDED") {
      if (swept || sweepExpired === undefined) return err("CAPACITY_EXCEEDED");
      swept = true;
      await sweepExpired();
    }
  }
  throw new Error("Session ID generator keeps returning existing IDs");
}
/** The live session of `cookieValue`, else a new one (no sweep, no rate limit). */
export async function ensureSession(useCases: SessionUseCases, cookieValue: string | undefined): Promise<Result<EnsuredSession, "CAPACITY_EXCEEDED">> {
  const existing = await resolveExistingSession(useCases, cookieValue);
  if (existing.sessionId !== undefined) return ok({ sessionId: existing.sessionId, created: false });
  const created = await createNewSession(useCases);
  return created.ok ? ok({ sessionId: created.value, created: true }) : created;
}/** Constant-time comparison of two ASCII tokens. */
export function tokensEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/** The session ID forwarded by the proxy, or undefined when absent or not proven by the proxy token. */
export function readTrustedSession(headers: Pick<Headers, "get">, proxyToken: string): string | undefined {
  const sessionId = headers.get(SESSION_HEADER);
  const token = headers.get(PROXY_TOKEN_HEADER);
  if (sessionId === null || token === null || sessionId === "") return undefined;
  return tokensEqual(token, proxyToken) ? sessionId : undefined;
}

/** Demo_Session ID hash (lowercase hex SHA-256): the Audit_Log actor and the rate-limit key. */
export function sessionHash(sessionId: string): string {
  return sha256Hex(sessionId);
}
