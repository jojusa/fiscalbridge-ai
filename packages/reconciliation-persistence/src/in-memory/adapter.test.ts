import {
  AuditRecordSchema,
  ExplanationRecordSchema,
  IdempotencyRecordSchema,
  ImportRecordSchema,
  ManualDecisionSchema,
  ReconciliationRunSchema,
  SessionRecordSchema,
  encodeContract,
} from "@fiscalbridge/financial-contracts";
import type { RunChange } from "@fiscalbridge/reconciliation-application";
import { describe, expect, it } from "vitest";
import {
  auditRecord,
  createRunIdempotency,
  decision,
  decisionIdempotency,
  explanationRecord,
  importRecord,
  importResult,
  reconciliationResult,
  run,
  sessionIdOf,
  sessionRecord,
  uuidOf,
} from "../../test/fixtures.js";
import { createInMemoryAdapter, type InMemoryAdapter } from "./adapter.js";
import { DEFAULT_CAPACITY_LIMITS } from "./limits.js";

const S1 = sessionIdOf(1);
const S2 = sessionIdOf(2);
const IMPORT_POLICY = { maxImportsPerSession: 20 };

async function withSession(adapter: InMemoryAdapter, sessionId: string, lastActivityAt?: string): Promise<void> {
  expect((await adapter.sessions.create(sessionRecord(sessionId, lastActivityAt))).ok).toBe(true);
}

async function createRun(adapter: InMemoryAdapter, sessionId: string, runId: string, key: string, movementsPerSide = 1) {
  return adapter.runs.create(sessionId, {
    run: run(runId, movementsPerSide),
    idempotency: createRunIdempotency(runId, key),
    auditRecords: [auditRecord(`audit-${runId}`)],
    maxRunsPerSession: 20,
  });
}

function approveChange(runId: string, expectedRunVersion: number, key: string): RunChange {
  return {
    runId,
    expectedRunVersion,
    nextRun: { ...run(runId), runVersion: expectedRunVersion + 1, result: reconciliationResult("Manually_Reconciled") },
    decisions: [decision(key, expectedRunVersion)],
    auditRecords: [auditRecord(`audit-${key}`, "approve_match")],
    idempotency: decisionIdempotency(runId, key, expectedRunVersion + 1),
  };
}

/** Everything observable about one session, to prove a failed write changed nothing. */
async function snapshot(adapter: InMemoryAdapter, sessionId: string, runId = "run-1") {
  return {
    usage: adapter.usage(),
    session: await adapter.sessions.get(sessionId),
    imports: await adapter.imports.count(sessionId),
    runs: await adapter.runs.list(sessionId),
    decisions: await adapter.decisions.list(sessionId, runId),
    audit: await adapter.audit.list(sessionId),
    createKey: await adapter.idempotency.get(sessionId, { operation: "create_run" }, uuidOf(1)),
    decisionKey: await adapter.idempotency.get(sessionId, { operation: "manual_decision", runId }, uuidOf(2)),
  };
}

describe("test fixtures", () => {
  it("are valid contract values", () => {
    expect(encodeContract(SessionRecordSchema, sessionRecord(S1)).ok).toBe(true);
    expect(encodeContract(ImportRecordSchema, importRecord("import-1", importResult("bank", 3))).ok).toBe(true);
    expect(encodeContract(ReconciliationRunSchema, run("run-1", 2)).ok).toBe(true);
    expect(encodeContract(ReconciliationRunSchema, approveChange("run-1", 0, uuidOf(2)).nextRun).ok).toBe(true);
    expect(encodeContract(ManualDecisionSchema, decision(uuidOf(2), 0)).ok).toBe(true);
    expect(encodeContract(IdempotencyRecordSchema, createRunIdempotency("run-1", uuidOf(1))).ok).toBe(true);
    expect(encodeContract(IdempotencyRecordSchema, decisionIdempotency("run-1", uuidOf(2), 1)).ok).toBe(true);
    expect(encodeContract(AuditRecordSchema, auditRecord("audit-1")).ok).toBe(true);
    expect(encodeContract(ExplanationRecordSchema, explanationRecord("e1")).ok).toBe(true);
  });
});

describe("limits", () => {
  it("defaults to 100 sessions, 500,000 movements, 256 MiB and 1,000 retained deletion records", () => {
    expect(createInMemoryAdapter().limits).toEqual(DEFAULT_CAPACITY_LIMITS);
    expect(DEFAULT_CAPACITY_LIMITS).toEqual({
      maxActiveSessions: 100,
      maxStoredMovements: 500_000,
      maxStoredBytes: 268_435_456,
      maxRetainedDeletionRecords: 1000,
      maxAuditRecordsPerSession: 2000,
      maxStoredAuditRecords: 50_000,
    });
  });

  it("rejects invalid limits at startup", () => {
    expect(() => createInMemoryAdapter({ limits: { maxActiveSessions: -1 } })).toThrow(RangeError);
    expect(() => createInMemoryAdapter({ limits: { maxStoredBytes: 1.5 } })).toThrow(RangeError);
    // At least the record of the deletion just made must stay readable.
    expect(() => createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 0 } })).toThrow(RangeError);
    expect(() => createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 2.5 } })).toThrow(RangeError);
    // A limit of 0 would refuse every audited operation.
    expect(() => createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 0 } })).toThrow(RangeError);
    expect(() => createInMemoryAdapter({ limits: { maxStoredAuditRecords: 0 } })).toThrow(RangeError);
  });
});

describe("sessions", () => {
  it("creates, reads and touches a session; reads are copies", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    expect(await adapter.sessions.create(sessionRecord(S1))).toEqual({ ok: false, error: "SESSION_EXISTS" });

    const read = await adapter.sessions.get(S1);
    expect(read).toEqual(sessionRecord(S1));
    if (read !== undefined) (read as { lastActivityAt: string }).lastActivityAt = "2030-01-01T00:00:00.000Z";
    expect(await adapter.sessions.get(S1)).toEqual(sessionRecord(S1));

    expect(await adapter.sessions.touch(S1, "2026-01-02T00:00:00.000Z")).toEqual({
      ok: true,
      value: sessionRecord(S1, "2026-01-02T00:00:00.000Z"),
    });
    expect(await adapter.sessions.touch(S2, "2026-01-02T00:00:00.000Z")).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });

  it("refuses a session beyond Max_Active_Sessions and leaves data unchanged", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxActiveSessions: 1 } });
    await withSession(adapter, S1);
    const before = adapter.usage();
    expect(await adapter.sessions.create(sessionRecord(S2))).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(adapter.usage()).toEqual(before);
    expect(await adapter.sessions.get(S2)).toBeUndefined();
  });

  it("lists inactive sessions by instant, then ID, regardless of fractional digits", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, sessionIdOf(3), "2026-01-01T00:00:00.5Z");
    await withSession(adapter, sessionIdOf(2), "2026-01-01T00:00:00Z");
    await withSession(adapter, sessionIdOf(1), "2026-01-01T00:00:00.000Z");
    await withSession(adapter, sessionIdOf(4), "2026-01-01T00:00:01.000Z");
    expect(await adapter.sessions.listInactiveSince("2026-01-01T00:00:00.500000000Z")).toEqual([
      sessionIdOf(1),
      sessionIdOf(2),
      sessionIdOf(3),
    ]);
    expect(await adapter.sessions.listInactiveSince("not a timestamp")).toEqual([]);
  });
});

describe("imports", () => {
  it("stores an import and returns the existing one for the same dedupe key", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    const first = importRecord("import-1", importResult("bank", 2));
    expect(await adapter.imports.insert(S1, first, IMPORT_POLICY)).toEqual({ ok: true, value: { record: first, created: true } });

    const again = { ...importRecord("import-2", importResult("bank", 2)), createdAt: "2026-01-01T00:05:00.000Z" };
    expect(await adapter.imports.insert(S1, again, IMPORT_POLICY)).toEqual({ ok: true, value: { record: first, created: false } });
    expect(await adapter.imports.count(S1)).toBe(1);

    // A different profile fingerprint is a different import (design §3.11).
    const otherProfile = importRecord("import-3", importResult("bank", 2), "other-profile");
    expect((await adapter.imports.insert(S1, otherProfile, IMPORT_POLICY)).ok).toBe(true);
    expect(
      await adapter.imports.findByDedupeKey(S1, {
        source: "bank",
        fileContentHash: first.importResult.fileContentHash,
        profileFingerprint: first.profileFingerprint,
        accountScopeId: first.importResult.accountScopeId,
      }),
    ).toEqual(first);
    expect(adapter.usage().storedMovements).toBe(4);
  });

  it("checks session, import ID and session limit in order", async () => {
    const adapter = createInMemoryAdapter();
    const record = importRecord("import-1", importResult("bank", 1));
    expect(await adapter.imports.insert(S1, record, IMPORT_POLICY)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    await withSession(adapter, S1);
    await adapter.imports.insert(S1, record, IMPORT_POLICY);
    const sameId = importRecord("import-1", importResult("ledger", 1));
    expect(await adapter.imports.insert(S1, sameId, IMPORT_POLICY)).toEqual({ ok: false, error: "IMPORT_ID_EXISTS" });
    const next = importRecord("import-2", importResult("ledger", 1));
    expect(await adapter.imports.insert(S1, next, { maxImportsPerSession: 1 })).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
  });

  it("refuses imports beyond Max_Stored_Movements or the byte limit and leaves data unchanged", async () => {
    const byMovements = createInMemoryAdapter({ limits: { maxStoredMovements: 3 } });
    await withSession(byMovements, S1);
    expect((await byMovements.imports.insert(S1, importRecord("import-1", importResult("bank", 2)), IMPORT_POLICY)).ok).toBe(true);
    const before = await snapshot(byMovements, S1);
    const tooMany = importRecord("import-2", importResult("ledger", 2));
    expect(await byMovements.imports.insert(S1, tooMany, IMPORT_POLICY)).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await snapshot(byMovements, S1)).toEqual(before);

    const byBytes = createInMemoryAdapter({ limits: { maxStoredBytes: 2_000 } });
    await withSession(byBytes, S1);
    const big = importRecord("import-1", importResult("bank", 10));
    expect(await byBytes.imports.insert(S1, big, IMPORT_POLICY)).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await byBytes.imports.count(S1)).toBe(0);
  });

  it("keeps amounts above 2^53 exact and isolates sessions", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    const result = importResult("bank", 1);
    const huge = 2n ** 53n + 1n;
    const record = importRecord("import-1", {
      ...result,
      movements: result.movements.map((m) => ({ ...m, signedAmount: { ...m.signedAmount, minorUnits: huge } })),
    });
    await adapter.imports.insert(S1, record, IMPORT_POLICY);
    expect((await adapter.imports.get(S1, "import-1"))?.importResult.movements[0]?.signedAmount.minorUnits).toBe(huge);
    expect(await adapter.imports.get(S2, "import-1")).toBeUndefined();
    expect(await adapter.imports.count(S2)).toBe(0);
  });
});

describe("runs", () => {
  it("creates a run with its idempotency and audit records", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    expect(await createRun(adapter, S1, "run-1", uuidOf(1))).toEqual({ ok: true, value: undefined });
    expect(await adapter.runs.get(S1, "run-1")).toEqual(run("run-1"));
    expect(await adapter.runs.count(S1)).toBe(1);
    expect(await adapter.idempotency.get(S1, { operation: "create_run" }, uuidOf(1))).toEqual(createRunIdempotency("run-1", uuidOf(1)));
    expect(await adapter.audit.list(S1)).toEqual([auditRecord("audit-run-1")]);
    // The run holds its own copies of both imports (Requirement 14.4): they count as stored movements.
    expect(adapter.usage().storedMovements).toBe(2);
  });

  it("checks run creation preconditions in the documented order", async () => {
    const adapter = createInMemoryAdapter();
    const base = { run: run("run-1"), idempotency: createRunIdempotency("run-1", uuidOf(1)), auditRecords: [], maxRunsPerSession: 20 };
    expect(await adapter.runs.create(S1, { ...base, run: run("run-1", 1, 1) })).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });
    expect(await adapter.runs.create(S1, { ...base, idempotency: decisionIdempotency("run-1", uuidOf(1), 0) })).toEqual({
      ok: false,
      error: "RUN_CHANGE_INVALID",
    });
    expect(await adapter.runs.create(S1, base)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    await withSession(adapter, S1);
    await adapter.runs.create(S1, base);
    expect(await adapter.runs.create(S1, { ...base, run: run("run-2"), idempotency: createRunIdempotency("run-2", uuidOf(1)) })).toEqual({
      ok: false,
      error: "IDEMPOTENCY_KEY_REUSED",
    });
    expect(await adapter.runs.create(S1, { ...base, idempotency: createRunIdempotency("run-1", uuidOf(9)) })).toEqual({
      ok: false,
      error: "RUN_ID_EXISTS",
    });
    expect(
      await adapter.runs.create(S1, {
        ...base,
        run: run("run-2"),
        idempotency: createRunIdempotency("run-2", uuidOf(9)),
        maxRunsPerSession: 1,
      }),
    ).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
  });

  it("refuses a run whose import copies exceed Max_Stored_Movements, writing nothing", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxStoredMovements: 3 } });
    await withSession(adapter, S1);
    const before = await snapshot(adapter, S1);
    expect(await createRun(adapter, S1, "run-1", uuidOf(1), 2)).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await snapshot(adapter, S1)).toEqual(before);
  });

  it("lists runs by creation time, then Run ID", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    const later = { ...run("run-a"), createdAt: "2026-01-02T00:00:00.000Z" };
    await adapter.runs.create(S1, { run: later, idempotency: createRunIdempotency("run-a", uuidOf(1)), auditRecords: [], maxRunsPerSession: 20 });
    await createRun(adapter, S1, "run-c", uuidOf(2));
    await createRun(adapter, S1, "run-b", uuidOf(3));
    expect((await adapter.runs.list(S1)).map((r) => r.runId)).toEqual(["run-b", "run-c", "run-a"]);
  });
});

describe("runs.commitChange", () => {
  async function prepared(limits?: { maxStoredBytes: number }): Promise<InMemoryAdapter> {
    const adapter = createInMemoryAdapter(limits === undefined ? {} : { limits });
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    await createRun(adapter, S1, "run-1", uuidOf(1));
    return adapter;
  }

  it("stores run, decisions, audit and idempotency records together and increments the version", async () => {
    const adapter = await prepared();
    const change = approveChange("run-1", 0, uuidOf(2));
    expect(await adapter.runs.commitChange(S1, change)).toEqual({ ok: true, value: undefined });
    expect(await adapter.runs.get(S1, "run-1")).toEqual(change.nextRun);
    expect(await adapter.decisions.list(S1, "run-1")).toEqual(change.decisions);
    expect(await adapter.audit.list(S1)).toEqual([auditRecord("audit-run-1"), ...change.auditRecords]);
    expect(await adapter.idempotency.get(S1, { operation: "manual_decision", runId: "run-1" }, uuidOf(2))).toEqual(change.idempotency);
  });

  it("checks preconditions, run existence, version and key in the documented order", async () => {
    const adapter = await prepared();
    const change = approveChange("run-1", 0, uuidOf(2));
    const wrongVersion = { ...change, nextRun: { ...change.nextRun, runVersion: 2 } };
    expect(await adapter.runs.commitChange(S1, wrongVersion)).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });
    const changedImports = { ...change, nextRun: { ...change.nextRun, bankImport: importResult("bank", 2) } };
    expect(await adapter.runs.commitChange(S1, changedImports)).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });
    const wrongScope = { ...change, idempotency: decisionIdempotency("run-9", uuidOf(2), 1) };
    expect(await adapter.runs.commitChange(S1, wrongScope)).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });

    // Another session's run is reported exactly like a missing run (Requirement 14.3).
    expect(await adapter.runs.commitChange(S2, change)).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
    expect(await adapter.runs.commitChange(S1, approveChange("run-1", 1, uuidOf(3)))).toEqual({ ok: false, error: "VERSION_CONFLICT" });

    expect((await adapter.runs.commitChange(S1, change)).ok).toBe(true);
    const reusedKey = { ...approveChange("run-1", 1, uuidOf(2)), nextRun: { ...change.nextRun, runVersion: 2 } };
    expect(await adapter.runs.commitChange(S1, reusedKey)).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("lets exactly one of concurrent changes with the same expected version win", async () => {
    const adapter = await prepared();
    const outcomes = await Promise.all(
      [2, 3, 4, 5, 6].map((n) => adapter.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(n)))),
    );
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.error)).toEqual(
      Array.from({ length: 4 }, () => "VERSION_CONFLICT"),
    );
    expect((await adapter.runs.get(S1, "run-1"))?.runVersion).toBe(1);
    expect(await adapter.decisions.list(S1, "run-1")).toHaveLength(1);
  });

  it("writes nothing when the change exceeds the byte limit", async () => {
    const reference = await prepared();
    const adapter = await prepared({ maxStoredBytes: reference.usage().storedBytes + 50 });
    const before = await snapshot(adapter, S1);
    expect(await adapter.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(2)))).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await snapshot(adapter, S1)).toEqual(before);
  });

  it("does not let callers mutate stored state through arguments or results", async () => {
    const adapter = await prepared();
    const change = approveChange("run-1", 0, uuidOf(2));
    await adapter.runs.commitChange(S1, change);
    const firstMatch = change.nextRun.result.matches[0];
    if (firstMatch !== undefined) (firstMatch as { status: string }).status = "Rejected";
    const read = await adapter.runs.get(S1, "run-1");
    expect(read?.result.matches[0]?.status).toBe("Manually_Reconciled");
    read?.result.matches.splice(0);
    expect((await adapter.runs.get(S1, "run-1"))?.result.matches).toHaveLength(1);
  });
});

describe("explanations", () => {
  it("caches per session, replaces by key and counts provider calls up to the quota", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    const record = explanationRecord("e1");
    expect(await adapter.explanations.put(S1, record)).toEqual({ ok: true, value: undefined });
    expect(await adapter.explanations.get(S1, record.key)).toEqual(record);
    expect(await adapter.explanations.get(S2, record.key)).toBeUndefined();
    const replaced = explanationRecord("e1", "Replaced summary");
    await adapter.explanations.put(S1, replaced);
    expect(await adapter.explanations.get(S1, record.key)).toEqual(replaced);

    expect(await adapter.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: true, value: { callsUsed: 1 } });
    expect(await adapter.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: true, value: { callsUsed: 2 } });
    expect(await adapter.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: false, error: "AI_QUOTA_EXCEEDED" });
    expect(await adapter.explanations.reserveProviderCall(S2, 2)).toEqual({ ok: true, value: { callsUsed: 1 } });
    expect(await adapter.explanations.put(sessionIdOf(9), record)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });
});

describe("deleteSessionData", () => {
  async function populated(): Promise<InMemoryAdapter> {
    const adapter = createInMemoryAdapter();
    for (const sessionId of [S1, S2]) {
      await withSession(adapter, sessionId);
      await adapter.imports.insert(sessionId, importRecord("import-1", importResult("bank", 2)), IMPORT_POLICY);
      await createRun(adapter, sessionId, "run-1", uuidOf(1));
      await adapter.runs.commitChange(sessionId, approveChange("run-1", 0, uuidOf(2)));
      await adapter.explanations.put(sessionId, explanationRecord("e1"));
      await adapter.explanations.reserveProviderCall(sessionId, 20);
    }
    return adapter;
  }

  it("erases every record of the session, then appends only the deletion record", async () => {
    const adapter = await populated();
    const otherBefore = await snapshot(adapter, S2);
    const deletion = auditRecord("audit-delete", "delete_session_data");
    expect(await adapter.sessions.deleteSessionData(S1, { auditRecord: deletion })).toEqual({ ok: true, value: undefined });

    expect(await adapter.sessions.get(S1)).toBeUndefined();
    expect(await adapter.imports.count(S1)).toBe(0);
    expect(await adapter.runs.list(S1)).toEqual([]);
    expect(await adapter.decisions.list(S1, "run-1")).toEqual([]);
    expect(await adapter.idempotency.get(S1, { operation: "create_run" }, uuidOf(1))).toBeUndefined();
    expect(await adapter.explanations.get(S1, explanationRecord("e1").key)).toBeUndefined();
    expect(await adapter.audit.list(S1)).toEqual([deletion]);

    // Writes to the erased session fail; the other session is untouched.
    expect(await adapter.audit.append(S1, auditRecord("late"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    expect(await adapter.explanations.reserveProviderCall(S1, 20)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    expect(await adapter.imports.insert(S1, importRecord("import-2", importResult("ledger", 1)), IMPORT_POLICY)).toEqual({
      ok: false,
      error: "SESSION_NOT_FOUND",
    });
    const otherAfter = await snapshot(adapter, S2);
    expect({ ...otherAfter, usage: undefined }).toEqual({ ...otherBefore, usage: undefined });
    expect(adapter.usage().activeSessions).toBe(1);
    expect(adapter.usage().storedMovements).toBe(otherBefore.usage.storedMovements / 2);
  });

  it("returns usage to the deletion records once every session is erased", async () => {
    const adapter = await populated();
    const deletion = auditRecord("audit-delete", "delete_session_data");
    await adapter.sessions.deleteSessionData(S1, { auditRecord: deletion });
    await adapter.sessions.deleteSessionData(S2, { auditRecord: deletion });
    const fresh = createInMemoryAdapter();
    await fresh.sessions.deleteSessionData(S1, { auditRecord: deletion });
    await fresh.sessions.deleteSessionData(S2, { auditRecord: deletion });
    expect(adapter.usage()).toEqual(fresh.usage());
    expect(adapter.usage().storedMovements).toBe(0);
  });

  it("refuses a retention sweep of a re-activated session and still logs deletion of unknown sessions", async () => {
    const adapter = await populated();
    await adapter.sessions.touch(S1, "2026-01-03T00:00:00.000Z");
    const before = await snapshot(adapter, S1);
    const expiry = { auditRecord: auditRecord("audit-expire", "expire_session"), onlyIfInactiveSince: "2026-01-02T00:00:00.000Z" };
    expect(await adapter.sessions.deleteSessionData(S1, expiry)).toEqual({ ok: false, error: "SESSION_ACTIVE" });
    expect(await snapshot(adapter, S1)).toEqual(before);
    expect((await adapter.sessions.deleteSessionData(S2, expiry)).ok).toBe(true);
    expect(await adapter.sessions.get(S2)).toBeUndefined();

    const unknown = sessionIdOf(7);
    expect(await adapter.sessions.deleteSessionData(unknown, expiry)).toEqual({ ok: true, value: undefined });
    expect(await adapter.audit.list(unknown)).toEqual([expiry.auditRecord]);
  });
});

describe("retained deletion records (bounded retention)", () => {
  const deletion = (n: number, action: "delete_session_data" | "expire_session" = "expire_session") =>
    auditRecord(`audit-del-${String(n)}`, action);

  it("keeps only the newest N deletion records and frees the bytes of the older ones", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 3 } });
    const references = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 3 } });
    for (let n = 1; n <= 10; n += 1) {
      await withSession(adapter, sessionIdOf(n));
      await adapter.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n) });
      expect(adapter.usage().retainedDeletionRecords).toBe(Math.min(n, 3));
    }
    for (const n of [8, 9, 10]) {
      await references.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n) });
    }
    for (let n = 1; n <= 7; n += 1) expect(await adapter.audit.list(sessionIdOf(n))).toEqual([]);
    for (const n of [8, 9, 10]) expect(await adapter.audit.list(sessionIdOf(n))).toEqual([deletion(n)]);
    // Evicted records leave no residue: usage equals an adapter that only ever saw the retained three.
    expect(adapter.usage()).toEqual(references.usage());
  });

  it("stays bounded when deletions of unknown session IDs are repeated (adversarial churn)", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 50 } });
    for (let n = 1; n <= 2_000; n += 1) {
      await adapter.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n, "delete_session_data") });
    }
    const usage = adapter.usage();
    expect(usage.retainedDeletionRecords).toBe(50);
    expect(usage.storedBytes).toBeLessThan(50 * 1024);
    expect(await adapter.audit.list(sessionIdOf(2_000))).toEqual([deletion(2_000, "delete_session_data")]);
    expect(await adapter.audit.list(sessionIdOf(1_950))).toEqual([]);
    expect(await adapter.audit.list(sessionIdOf(1_951))).toEqual([deletion(1_951, "delete_session_data")]);
  });

  it("deleting the same session ID again replaces its record instead of adding one", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 3 } });
    await adapter.sessions.deleteSessionData(sessionIdOf(1), { auditRecord: deletion(1) });
    await adapter.sessions.deleteSessionData(sessionIdOf(2), { auditRecord: deletion(2) });
    await adapter.sessions.deleteSessionData(sessionIdOf(1), { auditRecord: deletion(3) });
    expect(adapter.usage().retainedDeletionRecords).toBe(2);
    expect(await adapter.audit.list(sessionIdOf(1))).toEqual([deletion(3)]);
    // The re-deleted ID is now the newest: two more deletions evict session 2 first.
    await adapter.sessions.deleteSessionData(sessionIdOf(4), { auditRecord: deletion(4) });
    await adapter.sessions.deleteSessionData(sessionIdOf(5), { auditRecord: deletion(5) });
    expect(await adapter.audit.list(sessionIdOf(2))).toEqual([]);
    expect(await adapter.audit.list(sessionIdOf(1))).toEqual([deletion(3)]);
  });

  it("never evicts the Audit_Log of an active session, however many other sessions are erased", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 2 } });
    await withSession(adapter, S1);
    await createRun(adapter, S1, "run-1", uuidOf(1));
    await adapter.audit.append(S1, auditRecord("a-active", "export_run"));
    const before = await adapter.audit.list(S1);
    expect(before.length).toBe(2);
    for (let n = 10; n <= 40; n += 1) {
      await withSession(adapter, sessionIdOf(n));
      await adapter.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n) });
    }
    expect(await adapter.audit.list(S1)).toEqual(before);
    expect(adapter.usage().retainedDeletionRecords).toBe(2);
    expect(adapter.usage().activeSessions).toBe(1);
  });

  it("does not let deletion records starve a live session of the byte budget", async () => {
    const probe = createInMemoryAdapter();
    await probe.sessions.deleteSessionData(S1, { auditRecord: deletion(0) });
    const oneRecord = probe.usage().storedBytes;
    // Room for five deletion records only: without a bound, 300 deletions would exhaust it.
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 5, maxStoredBytes: oneRecord * 5 + 2_000 } });
    for (let n = 1; n <= 300; n += 1) {
      await adapter.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n) });
    }
    expect(adapter.usage().storedBytes).toBeLessThanOrEqual(oneRecord * 5 + 64);
    expect((await adapter.sessions.create(sessionRecord(S2))).ok).toBe(true);
  });

  it("re-creating an erased session ID takes its record back into the live Audit_Log, not the retention count", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 2 } });
    await adapter.sessions.deleteSessionData(S1, { auditRecord: deletion(1) });
    await withSession(adapter, S1);
    expect(adapter.usage().retainedDeletionRecords).toBe(0);
    for (let n = 10; n <= 20; n += 1) {
      await adapter.sessions.deleteSessionData(sessionIdOf(n), { auditRecord: deletion(n) });
    }
    expect(await adapter.audit.list(S1)).toEqual([deletion(1)]);
  });

  it("a refused retention sweep of an active session changes nothing, retained records included", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxRetainedDeletionRecords: 2 } });
    await adapter.sessions.deleteSessionData(sessionIdOf(8), { auditRecord: deletion(8) });
    await withSession(adapter, S1, "2026-01-03T00:00:00.000Z");
    const before = adapter.usage();
    const refused = await adapter.sessions.deleteSessionData(S1, {
      auditRecord: deletion(9),
      onlyIfInactiveSince: "2026-01-02T00:00:00.000Z",
    });
    expect(refused).toEqual({ ok: false, error: "SESSION_ACTIVE" });
    expect(adapter.usage()).toEqual(before);
    expect(await adapter.audit.list(sessionIdOf(8))).toEqual([deletion(8)]);
  });
});
describe("Audit_Log limits of live sessions (no silent loss, no eviction)", () => {
  const stable = (value: Awaited<ReturnType<typeof snapshot>>) => ({ ...value, usage: { ...value.usage, refusedAuditRecords: 0 } });
  async function fill(adapter: InMemoryAdapter, sessionId: string, count: number): Promise<void> {
    for (let n = 1; n <= count; n += 1) {
      expect((await adapter.audit.append(sessionId, auditRecord(`fill-${sessionId.slice(-2)}-${String(n)}`, "export_run"))).ok).toBe(true);
    }
  }

  it("refuses an append beyond the per-session limit and keeps every earlier record in order", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 3 } });
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    await fill(adapter, S1, 3);
    const before = await adapter.audit.list(S1);
    expect(await adapter.audit.append(S1, auditRecord("a-4", "export_run"))).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(await adapter.audit.list(S1)).toEqual(before);
    expect(adapter.usage().refusedAuditRecords).toBe(1);
    // The limit is per session: another session is not affected.
    expect((await adapter.audit.append(S2, auditRecord("b-1", "export_run"))).ok).toBe(true);
  });

  it("refuses an append beyond the global record limit with CAPACITY_EXCEEDED", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 5, maxStoredAuditRecords: 4 } });
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    await fill(adapter, S1, 3);
    await fill(adapter, S2, 1);
    expect(adapter.usage().storedAuditRecords).toBe(4);
    expect(await adapter.audit.append(S2, auditRecord("b-2", "export_run"))).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(adapter.usage().storedAuditRecords).toBe(4);
  });

  it("refuses an append that would exceed the stored-bytes limit", async () => {
    const probe = createInMemoryAdapter();
    await withSession(probe, S1);
    const sessionBytes = probe.usage().storedBytes;
    await probe.audit.append(S1, auditRecord("fill-01-1", "export_run"));
    const withOne = probe.usage().storedBytes;
    const adapter = createInMemoryAdapter({ limits: { maxStoredBytes: withOne + 10 } });
    await withSession(adapter, S1);
    expect(sessionBytes).toBeLessThan(withOne);
    await fill(adapter, S1, 1);
    expect(await adapter.audit.append(S1, auditRecord("fill-01-2", "export_run"))).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect((await adapter.audit.list(S1)).length).toBe(1);
  });

  it("canAppend answers like append without writing", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 2 } });
    await withSession(adapter, S1);
    expect(await adapter.audit.canAppend(S1, 2)).toEqual({ ok: true, value: undefined });
    expect(await adapter.audit.canAppend(S1, 3)).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(await adapter.audit.canAppend(S2, 1)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    expect(await adapter.audit.list(S1)).toEqual([]);
  });

  it("refuses run creation whose audit record does not fit, storing nothing", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 1 } });
    await withSession(adapter, S1);
    await fill(adapter, S1, 1);
    const before = stable(await snapshot(adapter, S1));
    expect(await createRun(adapter, S1, "run-1", uuidOf(1))).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(stable(await snapshot(adapter, S1))).toEqual(before);
    expect(await adapter.runs.get(S1, "run-1")).toBeUndefined();
  });

  it("refuses a decision whose audit record does not fit: Run_Version, decisions and idempotency stay unchanged", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 2 } });
    await withSession(adapter, S1);
    expect((await createRun(adapter, S1, "run-1", uuidOf(1))).ok).toBe(true);
    await fill(adapter, S1, 1);
    const before = stable(await snapshot(adapter, S1));
    expect(await adapter.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(2)))).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(stable(await snapshot(adapter, S1))).toEqual(before);
    expect((await adapter.runs.get(S1, "run-1"))?.runVersion).toBe(0);
    expect(await adapter.decisions.list(S1, "run-1")).toEqual([]);
  });

  it("stores an import together with its audit record, or neither", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 1 } });
    await withSession(adapter, S1);
    await withSession(adapter, S2);
    const record = importRecord("import-1", importResult("bank", 2));
    const audit = auditRecord("a-import", "import_movements");
    const stored = await adapter.imports.insert(S2, record, { ...IMPORT_POLICY, auditRecords: [audit] });
    expect(stored).toEqual({ ok: true, value: { record, created: true } });
    expect(await adapter.audit.list(S2)).toEqual([audit]);

    await fill(adapter, S1, 1);
    const before = stable(await snapshot(adapter, S1));
    expect(await adapter.imports.insert(S1, record, { ...IMPORT_POLICY, auditRecords: [auditRecord("a-import-2", "import_movements")] })).toEqual({
      ok: false,
      error: "SESSION_LIMIT_EXCEEDED",
    });
    expect(stable(await snapshot(adapter, S1))).toEqual(before);
    expect(await adapter.imports.count(S1)).toBe(0);
  });

  it("does not add the audit records of an import that already exists (deduplicated)", async () => {
    const adapter = createInMemoryAdapter();
    await withSession(adapter, S1);
    const record = importRecord("import-1", importResult("bank", 2));
    await adapter.imports.insert(S1, record, { ...IMPORT_POLICY, auditRecords: [auditRecord("a-1", "import_movements")] });
    const again = await adapter.imports.insert(S1, importRecord("import-2", importResult("bank", 2)), {
      ...IMPORT_POLICY,
      auditRecords: [auditRecord("a-2", "import_movements")],
    });
    expect(again).toEqual({ ok: true, value: { record, created: false } });
    expect((await adapter.audit.list(S1)).map((entry) => entry.recordId)).toEqual(["a-1"]);
  });

  it("always accepts a deletion record at the limits, and erasing a session frees its records", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 2, maxStoredAuditRecords: 2 } });
    await withSession(adapter, S1);
    await fill(adapter, S1, 2);
    expect(adapter.usage().storedAuditRecords).toBe(2);
    expect((await adapter.sessions.deleteSessionData(S1, { auditRecord: auditRecord("del", "delete_session_data") })).ok).toBe(true);
    expect((await adapter.audit.list(S1)).map((entry) => entry.recordId)).toEqual(["del"]);
    expect(adapter.usage().storedAuditRecords).toBe(1);
    await withSession(adapter, S2);
    expect((await adapter.audit.append(S2, auditRecord("b-1", "export_run"))).ok).toBe(true);
  });
});
describe("audit", () => {
  it("appends in order for an existing session only", async () => {
    const adapter = createInMemoryAdapter();
    expect(await adapter.audit.append(S1, auditRecord("a1"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    await withSession(adapter, S1);
    await adapter.audit.append(S1, auditRecord("a1"));
    await adapter.audit.append(S1, auditRecord("a2", "export_run"));
    expect(await adapter.audit.list(S1)).toEqual([auditRecord("a1"), auditRecord("a2", "export_run")]);
    expect(await adapter.audit.list(S2)).toEqual([]);
  });
});
