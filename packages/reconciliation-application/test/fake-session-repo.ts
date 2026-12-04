import { err, ok, type AuditRecord, type DemoSessionId, type Result, type SessionRecord } from "@fiscalbridge/financial-contracts";
import type {
  SessionCreateErrorCode,
  SessionDeleteErrorCode,
  SessionDeletion,
  SessionRepo,
  SessionTouchErrorCode,
} from "../src/ports.js";

/**
 * Minimal in-test SessionRepo that follows the Port TSDoc. It cannot be the
 * In_Memory_Adapter because reconciliation-application must not import
 * reconciliation-persistence. Other session data (imports, runs, decisions,
 * idempotency records, Explanations) is modelled as opaque labels per session
 * so tests can check that erasure removes everything.
 */
export class FakeSessionRepo implements SessionRepo {
  readonly sessions = new Map<DemoSessionId, SessionRecord>();
  readonly audit = new Map<DemoSessionId, AuditRecord[]>();
  readonly otherData = new Map<DemoSessionId, string[]>();
  /** Called inside `deleteSessionData` before the guard check, to simulate a concurrent touch. */
  beforeDelete: ((sessionId: DemoSessionId) => void) | undefined;

  constructor(private readonly maxActiveSessions = 100) {}

  create(session: SessionRecord): Promise<Result<SessionRecord, SessionCreateErrorCode>> {
    if (this.sessions.has(session.sessionId)) return Promise.resolve(err("SESSION_EXISTS"));
    if (this.sessions.size >= this.maxActiveSessions) return Promise.resolve(err("CAPACITY_EXCEEDED"));
    this.sessions.set(session.sessionId, { ...session });
    return Promise.resolve(ok({ ...session }));
  }

  get(sessionId: DemoSessionId): Promise<SessionRecord | undefined> {
    const session = this.sessions.get(sessionId);
    return Promise.resolve(session === undefined ? undefined : { ...session });
  }

  touch(sessionId: DemoSessionId, at: string): Promise<Result<SessionRecord, SessionTouchErrorCode>> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return Promise.resolve(err("SESSION_NOT_FOUND"));
    const next = { ...session, lastActivityAt: at };
    this.sessions.set(sessionId, next);
    return Promise.resolve(ok({ ...next }));
  }

  listInactiveSince(cutoff: string): Promise<readonly DemoSessionId[]> {
    const cutoffMs = Date.parse(cutoff);
    const ids = [...this.sessions.values()]
      .filter((session) => Date.parse(session.lastActivityAt) <= cutoffMs)
      .sort(
        (a, b) =>
          Date.parse(a.lastActivityAt) - Date.parse(b.lastActivityAt) ||
          (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
      )
      .map((session) => session.sessionId);
    return Promise.resolve(ids);
  }

  deleteSessionData(sessionId: DemoSessionId, deletion: SessionDeletion): Promise<Result<void, SessionDeleteErrorCode>> {
    this.beforeDelete?.(sessionId);
    const session = this.sessions.get(sessionId);
    if (
      deletion.onlyIfInactiveSince !== undefined &&
      session !== undefined &&
      Date.parse(session.lastActivityAt) > Date.parse(deletion.onlyIfInactiveSince)
    ) {
      return Promise.resolve(err("SESSION_ACTIVE"));
    }
    this.sessions.delete(sessionId);
    this.otherData.delete(sessionId);
    this.audit.set(sessionId, [deletion.auditRecord]);
    return Promise.resolve(ok(undefined));
  }

  /** Test seeding: pretend the session holds an Audit_Log record or other data. */
  seed(sessionId: DemoSessionId, labels: readonly string[], auditRecords: readonly AuditRecord[] = []): void {
    this.otherData.set(sessionId, [...labels]);
    this.audit.set(sessionId, [...auditRecords]);
  }
}
