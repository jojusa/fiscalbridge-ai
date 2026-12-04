/**
 * Demo_Session use cases (Requirements 14.1, 14.5, 14.6, 14.9, 16.1, 16.2; design §6).
 *
 * - `createSession`: a new anonymous Demo_Session with an ID from the
 *   ID_Generator_Port and timestamps from the Clock_Port. Max_Active_Sessions is
 *   enforced by the SessionRepo (`CAPACITY_EXCEEDED`, existing data unchanged).
 *   Session creation is not an audited operation in Requirement 16.1, so no
 *   Audit_Log record is written.
 * - `touchSession`: records activity. A session already past the Session_TTL is
 *   never revived: it is erased like the sweeper would erase it and the caller
 *   gets `SESSION_EXPIRED`, so it can start a new session.
 * - `sweepExpiredSessions`: one bounded pass of the Session_TTL sweeper. It does
 *   no scheduling; the composition root calls it periodically.
 * - `deleteSessionData`: the user's "Delete my data".
 *
 * Every erasure goes through `SessionRepo.deleteSessionData`, which removes the
 * session's imports, runs, Manual_Decisions, idempotency records, cached
 * Explanations, AI call counter and Audit_Log records in one atomic step and then
 * appends exactly one deletion Audit_Log record. That record holds only the
 * Requirement 16.1 fields: `actor` is the Demo_Session ID hash, `entityIds` is
 * empty (the raw session ID is the cookie value and is never logged,
 * Requirement 16.2).
 *
 * Expected conditions are returned as `Result` error codes. A Port that returns
 * a value violating its contract (for example an invalid session ID from the
 * ID_Generator_Port) is a programmer error and throws.
 */
import {
  AuditRecordSchema,
  DemoSessionIdSchema,
  SessionRecordSchema,
  err,
  isUtcTimestamp,
  ok,
  sha256Hex,
  validate,
  type AuditAction,
  type AuditRecord,
  type DemoSessionId,
  type Result,
  type SessionRecord,
} from "@fiscalbridge/financial-contracts";
import type { ClockPort, IdGeneratorPort, SessionRepo } from "../ports.js";

/** Default Session_TTL: 24 hours of inactivity (Requirement 14.5). */
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** Default number of sessions erased by one sweeper pass. */
export const DEFAULT_SWEEP_BATCH_SIZE = 100;

/** Ports needed by the session use cases. */
export interface SessionUseCaseDeps {
  readonly sessions: SessionRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
}

/** Session_TTL policy shared by `touchSession` and `sweepExpiredSessions`. */
export interface SessionTtlOptions {
  /** Inactivity period in milliseconds after which a session expires. Default 24 h. */
  readonly ttlMs?: number;
}

export interface SweepOptions extends SessionTtlOptions {
  /** Most sessions erased in this pass (bounded work per call). Default 100. */
  readonly maxSessions?: number;
}

export interface SweepReport {
  /** Sessions erased in this pass, each with one `expire_session` audit record. */
  readonly expiredCount: number;
  /** Listed sessions that became active again before erasure and were kept. */
  readonly reactivatedCount: number;
  /** True when more expired sessions remain for a later pass. */
  readonly hasMore: boolean;
}

export type CreateSessionErrorCode = "SESSION_EXISTS" | "CAPACITY_EXCEEDED";
export type TouchSessionErrorCode = "SESSION_ID_INVALID" | "SESSION_NOT_FOUND" | "SESSION_EXPIRED";
export type DeleteSessionDataErrorCode = "SESSION_ID_INVALID";

// ---------------------------------------------------------------- helpers

function positiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
  return value;
}

/** Current instant from the Clock_Port, as the timestamp string and epoch milliseconds. */
function readClock(clock: ClockPort): { readonly now: string; readonly nowMs: number } {
  const now = clock.nowUtc();
  const nowMs = Date.parse(now);
  if (!isUtcTimestamp(now) || Number.isNaN(nowMs)) {
    throw new TypeError("ClockPort.nowUtc() must return an ISO 8601 UTC timestamp");
  }
  return { now, nowMs };
}

/** UTC timestamp `ttlMs` before `nowMs`: sessions last active at or before it are expired. */
function expiryCutoff(nowMs: number, ttlMs: number): string {
  return new Date(nowMs - ttlMs).toISOString();
}

/** True when the session has been inactive for at least `ttlMs` (exactly the TTL counts as expired). */
function isExpired(session: SessionRecord, nowMs: number, ttlMs: number): boolean {
  return Date.parse(session.lastActivityAt) + ttlMs <= nowMs;
}

/** Demo_Session ID hash used as the audit actor: lowercase hex SHA-256 of the session ID. */
export function sessionActorHash(sessionId: DemoSessionId): string {
  return sha256Hex(sessionId);
}

function deletionAuditRecord(
  deps: SessionUseCaseDeps,
  sessionId: DemoSessionId,
  action: Extract<AuditAction, "delete_session_data" | "expire_session">,
  timestamp: string,
  outcomeCode: "OK" | "CAPACITY_RECLAIMED" = "OK",
): AuditRecord {
  const checked = validate(AuditRecordSchema, {
    recordId: deps.ids.recordId(),
    timestamp,
    actor: sessionActorHash(sessionId),
    action,
    entityIds: [],
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Deletion audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

/**
 * Erases an expired session unless it was active after `cutoff`.
 * Returns false when the repository reports the session active again.
 */
async function expireSession(
  deps: SessionUseCaseDeps,
  sessionId: DemoSessionId,
  cutoff: string,
  now: string,
  outcomeCode: "OK" | "CAPACITY_RECLAIMED" = "OK",
): Promise<boolean> {
  const deleted = await deps.sessions.deleteSessionData(sessionId, {
    auditRecord: deletionAuditRecord(deps, sessionId, "expire_session", now, outcomeCode),
    onlyIfInactiveSince: cutoff,
  });
  return deleted.ok;
}

// ---------------------------------------------------------------- use cases

/**
 * Creates a Demo_Session (Requirement 14.1). The session ID comes from the
 * ID_Generator_Port, which in production draws at least 128 random bits.
 * `CAPACITY_EXCEEDED` when Max_Active_Sessions is reached (Requirement 14.9);
 * `SESSION_EXISTS` if the generated ID collides with a stored one.
 */
export async function createSession(
  deps: SessionUseCaseDeps,
): Promise<Result<SessionRecord, CreateSessionErrorCode>> {
  const { now } = readClock(deps.clock);
  const checked = validate(SessionRecordSchema, {
    sessionId: deps.ids.sessionId(),
    createdAt: now,
    lastActivityAt: now,
  });
  if (!checked.ok) {
    throw new TypeError("IdGeneratorPort.sessionId() must return a valid Demo_Session ID");
  }
  const created = await deps.sessions.create(checked.value);
  return created.ok ? ok(created.value) : err(created.error);
}

/**
 * Records activity on a Demo_Session and returns the updated record.
 *
 * - `SESSION_ID_INVALID`: the ID (typically read from the cookie) is malformed.
 * - `SESSION_NOT_FOUND`: no such session (never created, deleted or swept).
 * - `SESSION_EXPIRED`: the session was inactive for at least the Session_TTL.
 *   Its data is erased now with one `expire_session` audit record, exactly as
 *   the sweeper would do, so expired data is never served (Requirement 14.5).
 */
export async function touchSession(
  deps: SessionUseCaseDeps,
  sessionId: string,
  options: SessionTtlOptions = {},
): Promise<Result<SessionRecord, TouchSessionErrorCode>> {
  const ttlMs = positiveSafeInteger(options.ttlMs ?? DEFAULT_SESSION_TTL_MS, "ttlMs");
  const id = validate(DemoSessionIdSchema, sessionId);
  if (!id.ok) return err("SESSION_ID_INVALID");

  const { now, nowMs } = readClock(deps.clock);
  const session = await deps.sessions.get(id.value);
  if (session === undefined) return err("SESSION_NOT_FOUND");

  if (isExpired(session, nowMs, ttlMs)) {
    // The guard keeps a concurrently re-activated session; it is then touched normally.
    if (await expireSession(deps, id.value, expiryCutoff(nowMs, ttlMs), now)) {
      return err("SESSION_EXPIRED");
    }
  }

  const touched = await deps.sessions.touch(id.value, now);
  return touched.ok ? ok(touched.value) : err(touched.error);
}

/**
 * One pass of the Session_TTL sweeper (Requirement 14.5). Erases up to
 * `maxSessions` sessions whose last activity is at or before now − TTL, oldest
 * first, each followed by one `expire_session` audit record. The cutoff is
 * passed to the repository as `onlyIfInactiveSince`, so a session touched after
 * it was listed is kept (`reactivatedCount`).
 */
export async function sweepExpiredSessions(
  deps: SessionUseCaseDeps,
  options: SweepOptions = {},
): Promise<SweepReport> {
  const ttlMs = positiveSafeInteger(options.ttlMs ?? DEFAULT_SESSION_TTL_MS, "ttlMs");
  const maxSessions = positiveSafeInteger(options.maxSessions ?? DEFAULT_SWEEP_BATCH_SIZE, "maxSessions");
  const { now, nowMs } = readClock(deps.clock);
  const cutoff = expiryCutoff(nowMs, ttlMs);

  const candidates = await deps.sessions.listInactiveSince(cutoff);
  const batch = candidates.slice(0, maxSessions);
  let expiredCount = 0;
  let reactivatedCount = 0;
  for (const sessionId of batch) {
    if (await expireSession(deps, sessionId, cutoff, now)) {
      expiredCount += 1;
    } else {
      reactivatedCount += 1;
    }
  }
  return { expiredCount, reactivatedCount, hasMore: candidates.length > batch.length };
}

/** Most listed candidates `reclaimIdleSession` tries (each try is one guarded deletion). */
const MAX_RECLAIM_ATTEMPTS = 10;

export interface ReclaimOptions {
  /**
   * Activity protection window in milliseconds: a session active within it is
   * never reclaimed. Must be positive.
   */
  readonly idleMs: number;
}

export interface ReclaimReport {
  /** True when one session was erased to free a Max_Active_Sessions slot. */
  readonly reclaimed: boolean;
}

/**
 * Capacity recovery (Requirement 14.10). Called only when Max_Active_Sessions
 * is reached after the Session_TTL sweep: erases the single least recently
 * active session that has been idle for at least `idleMs`, with one
 * `expire_session` audit record whose outcome is `CAPACITY_RECLAIMED`.
 * Sessions active within `idleMs` are protected. The cutoff is passed as
 * `onlyIfInactiveSince`, so a session touched after listing is kept and the
 * next candidate is tried (at most 10 tries, bounded work).
 */
export async function reclaimIdleSession(deps: SessionUseCaseDeps, options: ReclaimOptions): Promise<ReclaimReport> {
  const idleMs = positiveSafeInteger(options.idleMs, "idleMs");
  const { now, nowMs } = readClock(deps.clock);
  const cutoff = expiryCutoff(nowMs, idleMs);
  const candidates = await deps.sessions.listInactiveSince(cutoff);
  for (const sessionId of candidates.slice(0, MAX_RECLAIM_ATTEMPTS)) {
    if (await expireSession(deps, sessionId, cutoff, now, "CAPACITY_RECLAIMED")) return { reclaimed: true };
  }
  return { reclaimed: false };
}

/**
 * "Delete my data" (Requirement 14.6): erases every record of the session,
 * including its Audit_Log records, then appends one `delete_session_data` audit
 * record with only the Requirement 16.1 fields. Deleting a session that no
 * longer exists still succeeds and is audited, so retries are harmless.
 */
export async function deleteSessionData(
  deps: SessionUseCaseDeps,
  sessionId: string,
): Promise<Result<void, DeleteSessionDataErrorCode>> {
  const id = validate(DemoSessionIdSchema, sessionId);
  if (!id.ok) return err("SESSION_ID_INVALID");

  const { now } = readClock(deps.clock);
  const deleted = await deps.sessions.deleteSessionData(id.value, {
    auditRecord: deletionAuditRecord(deps, id.value, "delete_session_data", now),
  });
  if (!deleted.ok) {
    // Without `onlyIfInactiveSince` the repository has no reason to refuse.
    throw new TypeError(`SessionRepo.deleteSessionData refused an unguarded deletion: ${deleted.error}`);
  }
  return ok(undefined);
}
