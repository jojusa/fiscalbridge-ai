import { AuditRecordSchema, sha256Hex, validate, type AuditRecord } from "@fiscalbridge/financial-contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeSessionRepo } from "../../test/fake-session-repo.js";
import { FixedClock, SequentialIdGenerator } from "../testing/index.js";
import {
  DEFAULT_SESSION_TTL_MS,
  createSession,
  deleteSessionData,
  reclaimIdleSession,
  sessionActorHash,
  sweepExpiredSessions,
  touchSession,
  type SessionUseCaseDeps,
} from "./session.js";

const START = "2026-12-01T08:00:00.000Z";

let repo: FakeSessionRepo;
let clock: FixedClock;
let deps: SessionUseCaseDeps;

function setup(maxActiveSessions = 100): void {
  repo = new FakeSessionRepo(maxActiveSessions);
  clock = new FixedClock(START);
  deps = { sessions: repo, clock, ids: new SequentialIdGenerator("t") };
}

async function newSessionId(): Promise<string> {
  const created = await createSession(deps);
  if (!created.ok) throw new Error(`createSession failed: ${created.error}`);
  return created.value.sessionId;
}

function onlyAuditRecord(sessionId: string): AuditRecord {
  const records = repo.audit.get(sessionId) ?? [];
  expect(records).toHaveLength(1);
  const [record] = records;
  if (record === undefined) throw new Error("missing audit record");
  return record;
}

beforeEach(() => {
  setup();
});

describe("createSession (Requirements 14.1, 14.9)", () => {
  it("stores a session with the generated ID and Clock_Port timestamps, without an audit record", async () => {
    const created = await createSession(deps);
    expect(created).toEqual({
      ok: true,
      value: { sessionId: "t-session-000000000001", createdAt: START, lastActivityAt: START },
    });
    expect(repo.sessions.size).toBe(1);
    expect(repo.audit.size).toBe(0);
  });

  it("returns CAPACITY_EXCEEDED at Max_Active_Sessions and leaves existing sessions unchanged", async () => {
    setup(2);
    const first = await newSessionId();
    await newSessionId();
    const before = structuredClone([...repo.sessions.entries()]);
    expect(await createSession(deps)).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect([...repo.sessions.entries()]).toEqual(before);
    expect(repo.sessions.has(first)).toBe(true);
  });

  it("throws when the ID_Generator_Port returns an invalid session ID (programmer error)", async () => {
    deps = { ...deps, ids: { sessionId: () => "short", recordId: () => "r-1" } };
    await expect(createSession(deps)).rejects.toThrow(TypeError);
  });
});

describe("touchSession (Requirement 14.5)", () => {
  it("updates lastActivityAt to the Clock_Port time", async () => {
    const id = await newSessionId();
    const now = clock.advance({ hours: 3 });
    expect(await touchSession(deps, id)).toEqual({
      ok: true,
      value: { sessionId: id, createdAt: START, lastActivityAt: now },
    });
  });

  it("rejects a malformed ID and an unknown session", async () => {
    expect(await touchSession(deps, "bad id")).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(await touchSession(deps, "t-session-999999999999")).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });

  it("keeps a session touched 1 ms before the TTL elapses", async () => {
    const id = await newSessionId();
    clock.advance(DEFAULT_SESSION_TTL_MS - 1);
    const touched = await touchSession(deps, id);
    expect(touched.ok).toBe(true);
    expect(repo.sessions.has(id)).toBe(true);
  });

  it("erases a session inactive for exactly the TTL and reports SESSION_EXPIRED", async () => {
    const id = await newSessionId();
    repo.seed(id, ["import", "run", "decision", "idempotency", "explanation"]);
    const now = clock.advance({ hours: 24 });
    expect(await touchSession(deps, id)).toEqual({ ok: false, error: "SESSION_EXPIRED" });
    expect(repo.sessions.has(id)).toBe(false);
    expect(repo.otherData.has(id)).toBe(false);
    expect(onlyAuditRecord(id)).toMatchObject({ action: "expire_session", timestamp: now, outcomeCode: "OK" });
  });

  it("honours a custom TTL", async () => {
    const id = await newSessionId();
    clock.advance({ minutes: 10 });
    expect(await touchSession(deps, id, { ttlMs: 10 * 60 * 1000 })).toEqual({ ok: false, error: "SESSION_EXPIRED" });
  });
});

describe("sweepExpiredSessions (Requirement 14.5)", () => {
  it("erases sessions inactive for at least 24 h, keeps the others, and audits each erasure once", async () => {
    const old = await newSessionId();
    clock.advance(1);
    const recent = await newSessionId();
    const oldAudit: AuditRecord = {
      recordId: "earlier-record",
      timestamp: START,
      actor: sha256Hex(old),
      action: "import_movements",
      entityIds: ["import-1"],
      outcomeCode: "OK",
    };
    repo.seed(old, ["import", "run", "decision", "idempotency", "explanation"], [oldAudit]);

    const now = clock.advance(DEFAULT_SESSION_TTL_MS - 1); // old: exactly 24 h; recent: 1 ms short
    expect(await sweepExpiredSessions(deps)).toEqual({ expiredCount: 1, reactivatedCount: 0, hasMore: false });

    expect(repo.sessions.has(old)).toBe(false);
    expect(repo.otherData.has(old)).toBe(false);
    const record = onlyAuditRecord(old); // the earlier import audit record is gone too
    expect(record).toEqual({
      recordId: "t-record-000000000001",
      timestamp: now,
      actor: sha256Hex(old),
      action: "expire_session",
      entityIds: [],
      outcomeCode: "OK",
    });
    expect(repo.sessions.has(recent)).toBe(true);

    clock.advance(1);
    expect(await sweepExpiredSessions(deps)).toEqual({ expiredCount: 1, reactivatedCount: 0, hasMore: false });
    expect(repo.sessions.size).toBe(0);
  });

  it("keeps a session re-activated between listing and erasure", async () => {
    const id = await newSessionId();
    clock.advance({ days: 2 });
    repo.beforeDelete = (sessionId) => {
      repo.sessions.set(sessionId, { sessionId, createdAt: START, lastActivityAt: clock.nowUtc() });
    };
    expect(await sweepExpiredSessions(deps)).toEqual({ expiredCount: 0, reactivatedCount: 1, hasMore: false });
    expect(repo.sessions.has(id)).toBe(true);
    expect(repo.audit.has(id)).toBe(false);
  });

  it("erases at most maxSessions per pass, oldest first", async () => {
    const first = await newSessionId();
    clock.advance(1);
    const second = await newSessionId();
    clock.advance(1);
    const third = await newSessionId();
    clock.advance({ days: 1 });

    expect(await sweepExpiredSessions(deps, { maxSessions: 2 })).toEqual({ expiredCount: 2, reactivatedCount: 0, hasMore: true });
    expect(repo.sessions.has(first)).toBe(false);
    expect(repo.sessions.has(second)).toBe(false);
    expect(repo.sessions.has(third)).toBe(true);
    expect(await sweepExpiredSessions(deps, { maxSessions: 2 })).toEqual({ expiredCount: 1, reactivatedCount: 0, hasMore: false });
  });

  it("rejects a non-positive TTL or batch size as a configuration error", async () => {
    await expect(sweepExpiredSessions(deps, { ttlMs: 0 })).rejects.toThrow(RangeError);
    await expect(sweepExpiredSessions(deps, { maxSessions: 0 })).rejects.toThrow(RangeError);
  });
});

describe("reclaimIdleSession (Requirement 14.10, FB-CERT-01)", () => {
  const GRACE_MS = 10 * 60 * 1000;

  it("erases the least recently active session idle for at least the grace period, audited as CAPACITY_RECLAIMED", async () => {
    const older = await newSessionId();
    clock.advance({ minutes: 1 });
    const newer = await newSessionId();
    repo.seed(older, ["import", "run"]);
    const now = clock.advance({ minutes: 11 }); // older idle 12 min, newer idle 11 min
    expect(await reclaimIdleSession(deps, { idleMs: GRACE_MS })).toEqual({ reclaimed: true });
    expect(repo.sessions.has(older)).toBe(false);
    expect(repo.otherData.has(older)).toBe(false);
    expect(repo.sessions.has(newer)).toBe(true);
    expect(onlyAuditRecord(older)).toMatchObject({ action: "expire_session", timestamp: now, entityIds: [], outcomeCode: "CAPACITY_RECLAIMED" });
  });

  it("never erases a session active within the grace period", async () => {
    const id = await newSessionId();
    clock.advance(GRACE_MS - 1);
    expect(await reclaimIdleSession(deps, { idleMs: GRACE_MS })).toEqual({ reclaimed: false });
    expect(repo.sessions.has(id)).toBe(true);
    expect(repo.audit.has(id)).toBe(false);
  });

  it("keeps a session re-activated between listing and erasure and tries the next candidate", async () => {
    const first = await newSessionId();
    clock.advance(1);
    const second = await newSessionId();
    clock.advance(GRACE_MS);
    let reactivated = false;
    repo.beforeDelete = (sessionId) => {
      if (reactivated) return;
      reactivated = true;
      repo.sessions.set(sessionId, { sessionId, createdAt: START, lastActivityAt: clock.nowUtc() });
    };
    expect(await reclaimIdleSession(deps, { idleMs: GRACE_MS })).toEqual({ reclaimed: true });
    expect(repo.sessions.has(first)).toBe(true);
    expect(repo.sessions.has(second)).toBe(false);
  });

  it("rejects a non-positive grace period as a configuration error", async () => {
    await expect(reclaimIdleSession(deps, { idleMs: 0 })).rejects.toThrow(RangeError);
  });
});

describe("deleteSessionData (Requirements 14.6, 16.1, 16.2)", () => {
  it("erases all session data including audit records, then appends one record with only Req 16.1 fields", async () => {
    const id = await newSessionId();
    const earlier: AuditRecord = {
      recordId: "earlier-record",
      timestamp: START,
      actor: sha256Hex(id),
      action: "create_run",
      entityIds: ["run-1"],
      runVersion: 0,
      outcomeCode: "OK",
    };
    repo.seed(id, ["import", "run", "decision", "idempotency", "explanation"], [earlier]);
    const now = clock.advance({ minutes: 5 });

    expect(await deleteSessionData(deps, id)).toEqual({ ok: true, value: undefined });
    expect(repo.sessions.has(id)).toBe(false);
    expect(repo.otherData.has(id)).toBe(false);

    const record = onlyAuditRecord(id);
    expect(Object.keys(record).sort()).toEqual(["action", "actor", "entityIds", "outcomeCode", "recordId", "timestamp"]);
    expect(validate(AuditRecordSchema, record).ok).toBe(true);
    expect(record).toEqual({
      recordId: "t-record-000000000001",
      timestamp: now,
      actor: sessionActorHash(id),
      action: "delete_session_data",
      entityIds: [],
      outcomeCode: "OK",
    });
    // The raw session ID (the cookie value) appears nowhere in the record.
    expect(JSON.stringify(record)).not.toContain(id);
  });

  it("succeeds and audits again when the session is already gone", async () => {
    const id = await newSessionId();
    expect((await deleteSessionData(deps, id)).ok).toBe(true);
    expect((await deleteSessionData(deps, id)).ok).toBe(true);
    expect(onlyAuditRecord(id).action).toBe("delete_session_data");
  });

  it("rejects a malformed session ID without touching data", async () => {
    await newSessionId();
    expect(await deleteSessionData(deps, "bad/id")).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(repo.sessions.size).toBe(1);
  });
});

describe("sessionActorHash", () => {
  it("is the lowercase hex SHA-256 of the session ID", () => {
    // SHA-256("abc") known-answer vector.
    expect(sessionActorHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
