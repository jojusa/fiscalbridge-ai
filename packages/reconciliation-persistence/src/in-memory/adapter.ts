import {
  err,
  ok,
  type AuditRecord,
  type DemoSessionId,
  type ExplanationCacheKey,
  type ExplanationRecord,
  type IdempotencyRecord,
  type IdempotencyScope,
  type ImportDedupeKey,
  type ImportRecord,
  type ManualDecision,
  type ReconciliationRun,
  type Result,
  type SessionRecord,
} from "@fiscalbridge/financial-contracts";
import type {
  AuditAppendErrorCode,
  AuditLogRepo,
  ExplanationRepo,
  IdempotencyRepo,
  ImportResultRepo,
  ManualDecisionRepo,
  PersistencePorts,
  RunChange,
  RunRepo,
  SessionRepo,
} from "@fiscalbridge/reconciliation-application";
import { cloneData, deepEqual, estimateBytes } from "./data.js";
import { compareKeys, instantKey } from "./instant.js";
import { resolveCapacityLimits, type CapacityLimits, type CapacityUsage } from "./limits.js";

/**
 * In_Memory_Adapter (P0): every persistence Port of the Application_Layer backed
 * by `Map`s in the memory of one Node.js process (Requirements 15.2, 15.4).
 *
 * Atomicity (Requirements 8.13, 15.3). Every operation runs its checks and all of
 * its writes synchronously, inside the call, before the returned Promise settles.
 * There is no `await` between a check and the write it guards, so within one
 * process no other operation can interleave: of several concurrent
 * `commitChange` calls with the same expected Run_Version exactly one succeeds.
 * Each operation first validates, clones and measures everything it will store
 * ("prepare"), then applies plain `Map` writes that cannot fail ("apply"), so an
 * error leaves every store unchanged. Nothing is guaranteed across processes or
 * instances.
 *
 * Immutability. Values are deep-copied on write and on read; callers never hold
 * a reference into stored state. Arguments are trusted to be validated contract
 * values (the Port precondition). The adapter does not re-validate them: it keeps
 * them as given and returns deep-equal copies, so there is no deserialization
 * step that Requirement 3.6 would cover (the P1 PostgreSQL_Adapter validates rows
 * on read). It checks only the structural preconditions it relies on
 * (`RUN_CHANGE_INVALID`).
 */
export interface InMemoryAdapter extends PersistencePorts {
  /** The effective Capacity_Limits of this adapter. */
  readonly limits: CapacityLimits;
  /** Current consumption against the Capacity_Limits. */
  usage(): CapacityUsage;
}

export interface InMemoryAdapterOptions {
  /** Overrides of the default Capacity_Limits (100 sessions, 500,000 movements, 256 MiB). */
  readonly limits?: Partial<CapacityLimits>;
}

interface StoredImport {
  readonly record: ImportRecord;
  readonly bytes: number;
  readonly movements: number;
}

interface StoredRun {
  readonly run: ReconciliationRun;
  readonly bytes: number;
  readonly resultBytes: number;
  readonly movements: number;
  readonly createdAtKey: string;
}

interface Stored<T> {
  readonly value: T;
  readonly bytes: number;
}

interface SessionState {
  session: SessionRecord;
  sessionBytes: number;
  lastActivityKey: string;
  readonly imports: Map<string, StoredImport>;
  readonly importIdByDedupeKey: Map<string, string>;
  readonly runs: Map<string, StoredRun>;
  readonly decisions: Map<string, ManualDecision[]>;
  readonly idempotency: Map<string, Stored<IdempotencyRecord>>;
  readonly explanations: Map<string, Stored<ExplanationRecord>>;
  providerCalls: number;
  /** Stored bytes of this session, Audit_Log excluded. */
  bytes: number;
  /** Stored movements of this session (imports and run copies). */
  movements: number;
}

interface AuditLog {
  readonly records: AuditRecord[];
  bytes: number;
}

/** Runs `operation` synchronously and settles a Promise with its value (or its exception). */
function settle<T>(operation: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    resolve(operation());
  });
}

function dedupeKeyOf(key: ImportDedupeKey): string {
  return JSON.stringify([key.source, key.fileContentHash, key.profileFingerprint, key.accountScopeId]);
}

function dedupeKeyOfRecord(record: ImportRecord): string {
  return dedupeKeyOf({
    source: record.importResult.profile.source,
    fileContentHash: record.importResult.fileContentHash,
    profileFingerprint: record.profileFingerprint,
    accountScopeId: record.importResult.accountScopeId,
  });
}

function idempotencyKeyOf(scope: IdempotencyScope, idempotencyKey: string): string {
  return JSON.stringify(
    scope.operation === "create_run" ? [scope.operation, idempotencyKey] : [scope.operation, scope.runId, idempotencyKey],
  );
}

function explanationKeyOf(key: ExplanationCacheKey): string {
  return JSON.stringify([key.evidenceHash, key.provider, key.model, key.promptVersion]);
}

function runMovements(run: ReconciliationRun): number {
  return run.bankImport.movements.length + run.ledgerImport.movements.length;
}

function sumBytes(values: readonly unknown[]): number {
  let total = 0;
  for (const value of values) total += estimateBytes(value);
  return total;
}

/** Fields of a run that only `result` and `runVersion` may change. */
function sameImmutableRunData(next: ReconciliationRun, stored: ReconciliationRun): boolean {
  const keys = new Set([...Object.keys(next), ...Object.keys(stored)]);
  for (const key of keys) {
    if (key === "result" || key === "runVersion") continue;
    if (!deepEqual(next[key as keyof ReconciliationRun], stored[key as keyof ReconciliationRun])) return false;
  }
  return true;
}

/** Structural preconditions of `RunRepo.commitChange` (`RUN_CHANGE_INVALID`). */
function validRunChange(change: RunChange, stored: ReconciliationRun | undefined): boolean {
  const { runId, expectedRunVersion, nextRun, decisions, idempotency } = change;
  if (!Number.isSafeInteger(expectedRunVersion) || expectedRunVersion < 0) return false;
  if (nextRun.runId !== runId || nextRun.runVersion !== expectedRunVersion + 1) return false;
  if (decisions.some((decision) => decision.expectedRunVersion !== expectedRunVersion)) return false;
  if (idempotency.scope.operation !== "manual_decision" || idempotency.scope.runId !== runId) return false;
  if (idempotency.outcome.runId !== runId || idempotency.outcome.runVersion !== nextRun.runVersion) return false;
  return stored === undefined || sameImmutableRunData(nextRun, stored);
}

/** Creates an empty In_Memory_Adapter. Invalid limits throw `RangeError` (startup configuration error). */
export function createInMemoryAdapter(options: InMemoryAdapterOptions = {}): InMemoryAdapter {
  const limits = resolveCapacityLimits(options.limits);
  const sessionStates = new Map<string, SessionState>();
  const auditLogs = new Map<string, AuditLog>();
  /**
   * IDs of erased sessions whose only Audit_Log record is the deletion record, oldest first.
   * Bounded by `maxRetainedDeletionRecords`; an ID leaves it when it is re-created or evicted.
   */
  const retiredLogs = new Set<string>();
  let storedMovements = 0;
  let storedBytes = 0;
  /** Audit_Log records stored across all sessions (live logs and deletion records). */
  let storedAuditRecords = 0;
  /** Audit_Log records refused for lack of room (Requirement 16.4); never reset. */
  let refusedAuditRecords = 0;

  const fitsBytes = (delta: number): boolean => delta <= 0 || storedBytes + delta <= limits.maxStoredBytes;
  const fitsMovements = (delta: number): boolean => delta <= 0 || storedMovements + delta <= limits.maxStoredMovements;

  /**
   * Check step: why `count` more Audit_Log records of `sessionId` would not fit, or undefined when
   * they fit (Requirement 16.4). Writes that carry audit records call it before any write, so a
   * refusal leaves every store unchanged and drops no earlier record. Counts refused records.
   */
  const auditRefusal = (sessionId: DemoSessionId, count: number): "SESSION_LIMIT_EXCEEDED" | "CAPACITY_EXCEEDED" | undefined => {
    if (count <= 0) return undefined;
    let refusal: "SESSION_LIMIT_EXCEEDED" | "CAPACITY_EXCEEDED" | undefined;
    if ((auditLogs.get(sessionId)?.records.length ?? 0) + count > limits.maxAuditRecordsPerSession) refusal = "SESSION_LIMIT_EXCEEDED";
    else if (storedAuditRecords + count > limits.maxStoredAuditRecords) refusal = "CAPACITY_EXCEEDED";
    if (refusal !== undefined) refusedAuditRecords += count;
    return refusal;
  };

  /** Apply step: appends already-cloned audit records with their measured size. */
  const appendAudit = (sessionId: DemoSessionId, records: readonly AuditRecord[], bytes: number): void => {
    if (records.length === 0) return;
    let log = auditLogs.get(sessionId);
    if (log === undefined) {
      log = { records: [], bytes: 0 };
      auditLogs.set(sessionId, log);
    }
    log.records.push(...records);
    log.bytes += bytes;
    storedBytes += bytes;
    storedAuditRecords += records.length;
  };

  /**
   * Apply step: keeps the deletion record of `sessionId` as the newest retained one and drops the
   * oldest ones beyond `maxRetainedDeletionRecords`. Live sessions are never in `retiredLogs`.
   */
  const retire = (sessionId: DemoSessionId): void => {
    retiredLogs.delete(sessionId);
    retiredLogs.add(sessionId);
    for (const oldest of retiredLogs) {
      if (retiredLogs.size <= limits.maxRetainedDeletionRecords) break;
      retiredLogs.delete(oldest);
      const evicted = auditLogs.get(oldest);
      if (evicted !== undefined) {
        auditLogs.delete(oldest);
        storedBytes -= evicted.bytes;
        storedAuditRecords -= evicted.records.length;
      }
    }
  };

  /** Apply step: changes the byte and movement accounting of a session. */
  const account = (state: SessionState, bytes: number, movements: number): void => {
    state.bytes += bytes;
    state.movements += movements;
    storedBytes += bytes;
    storedMovements += movements;
  };

  // ---------------------------------------------------------------- sessions

  const sessions: SessionRepo = {
    create: (session) =>
      settle((): Result<SessionRecord, "SESSION_EXISTS" | "CAPACITY_EXCEEDED"> => {
        if (sessionStates.has(session.sessionId)) return err("SESSION_EXISTS");
        if (sessionStates.size >= limits.maxActiveSessions) return err("CAPACITY_EXCEEDED");
        const value = cloneData(session);
        const bytes = estimateBytes(value);
        if (!fitsBytes(bytes)) return err("CAPACITY_EXCEEDED");
        const state: SessionState = {
          session: value,
          sessionBytes: bytes,
          lastActivityKey: instantKey(value.lastActivityAt) ?? "",
          imports: new Map(),
          importIdByDedupeKey: new Map(),
          runs: new Map(),
          decisions: new Map(),
          idempotency: new Map(),
          explanations: new Map(),
          providerCalls: 0,
          bytes: 0,
          movements: 0,
        };
        sessionStates.set(value.sessionId, state);
        // A re-created ID keeps its earlier deletion record as the start of its live Audit_Log.
        retiredLogs.delete(value.sessionId);
        account(state, bytes, 0);
        return ok(cloneData(value));
      }),

    get: (sessionId) => settle(() => cloneData(sessionStates.get(sessionId)?.session)),

    touch: (sessionId, at) =>
      settle((): Result<SessionRecord, "SESSION_NOT_FOUND"> => {
        const state = sessionStates.get(sessionId);
        if (state === undefined) return err("SESSION_NOT_FOUND");
        const next: SessionRecord = { ...state.session, lastActivityAt: at };
        const bytes = estimateBytes(next);
        // Touch is never refused for capacity: its size change is a few bytes at most.
        account(state, bytes - state.sessionBytes, 0);
        state.session = next;
        state.sessionBytes = bytes;
        state.lastActivityKey = instantKey(at) ?? "";
        return ok(cloneData(next));
      }),

    listInactiveSince: (cutoff) =>
      settle((): readonly DemoSessionId[] => {
        const cutoffKey = instantKey(cutoff);
        if (cutoffKey === undefined) return [];
        return [...sessionStates.values()]
          .filter((state) => state.lastActivityKey <= cutoffKey)
          .sort(
            (a, b) =>
              compareKeys(a.lastActivityKey, b.lastActivityKey) || compareKeys(a.session.sessionId, b.session.sessionId),
          )
          .map((state) => state.session.sessionId);
      }),

    deleteSessionData: (sessionId, deletion) =>
      settle((): Result<void, "SESSION_ACTIVE"> => {
        const state = sessionStates.get(sessionId);
        if (state !== undefined && deletion.onlyIfInactiveSince !== undefined) {
          const cutoffKey = instantKey(deletion.onlyIfInactiveSince);
          // An unreadable cutoff never deletes: the safe answer is "still active".
          if (cutoffKey === undefined || state.lastActivityKey > cutoffKey) return err("SESSION_ACTIVE");
        }
        const record = cloneData(deletion.auditRecord);
        const recordBytes = estimateBytes(record);
        if (state !== undefined) {
          sessionStates.delete(sessionId);
          storedBytes -= state.bytes;
          storedMovements -= state.movements;
        }
        const log = auditLogs.get(sessionId);
        if (log !== undefined) {
          auditLogs.delete(sessionId);
          storedBytes -= log.bytes;
          storedAuditRecords -= log.records.length;
        }
        // The deletion record is always kept, even at the byte limit: it is the trace of the erasure.
        appendAudit(sessionId, [record], recordBytes);
        retire(sessionId);
        return ok(undefined);
      }),
  };

  // ---------------------------------------------------------------- imports

  const imports: ImportResultRepo = {
    insert: (sessionId, record, options) =>
      settle(() => {
        const state = sessionStates.get(sessionId);
        if (state === undefined) return err("SESSION_NOT_FOUND");
        const dedupeKey = dedupeKeyOfRecord(record);
        const existingId = state.importIdByDedupeKey.get(dedupeKey);
        const existing = existingId === undefined ? undefined : state.imports.get(existingId);
        if (existing !== undefined) return ok({ record: cloneData(existing.record), created: false });
        if (state.imports.has(record.importId)) return err("IMPORT_ID_EXISTS");
        if (!(state.imports.size < options.maxImportsPerSession)) return err("SESSION_LIMIT_EXCEEDED");
        const value = cloneData(record);
        const auditValues = cloneData([...(options.auditRecords ?? [])]);
        const movements = value.importResult.movements.length;
        const bytes = estimateBytes(value);
        const auditBytes = sumBytes(auditValues);
        const refusal = auditRefusal(sessionId, auditValues.length);
        if (refusal !== undefined) return err(refusal);
        if (!fitsMovements(movements) || !fitsBytes(bytes + auditBytes)) return err("CAPACITY_EXCEEDED");
        state.imports.set(value.importId, { record: value, bytes, movements });
        state.importIdByDedupeKey.set(dedupeKey, value.importId);
        account(state, bytes, movements);
        appendAudit(sessionId, auditValues, auditBytes);
        return ok({ record: cloneData(value), created: true });
      }),

    get: (sessionId, importId) => settle(() => cloneData(sessionStates.get(sessionId)?.imports.get(importId)?.record)),

    findByDedupeKey: (sessionId, key) =>
      settle(() => {
        const state = sessionStates.get(sessionId);
        const importId = state?.importIdByDedupeKey.get(dedupeKeyOf(key));
        return importId === undefined ? undefined : cloneData(state?.imports.get(importId)?.record);
      }),

    count: (sessionId) => settle(() => sessionStates.get(sessionId)?.imports.size ?? 0),
  };

  // ---------------------------------------------------------------- runs

  const runs: RunRepo = {
    get: (sessionId, runId) => settle(() => cloneData(sessionStates.get(sessionId)?.runs.get(runId)?.run)),

    list: (sessionId) =>
      settle((): readonly ReconciliationRun[] => {
        const stored = [...(sessionStates.get(sessionId)?.runs.values() ?? [])];
        return stored
          .sort((a, b) => compareKeys(a.createdAtKey, b.createdAtKey) || compareKeys(a.run.runId, b.run.runId))
          .map((entry) => cloneData(entry.run));
      }),

    count: (sessionId) => settle(() => sessionStates.get(sessionId)?.runs.size ?? 0),

    create: (sessionId, creation) =>
      settle(() => {
        const { run, idempotency, auditRecords, maxRunsPerSession } = creation;
        if (
          run.runVersion !== 0 ||
          idempotency.scope.operation !== "create_run" ||
          idempotency.outcome.runId !== run.runId ||
          idempotency.outcome.runVersion !== 0
        ) {
          return err("RUN_CHANGE_INVALID");
        }
        const state = sessionStates.get(sessionId);
        if (state === undefined) return err("SESSION_NOT_FOUND");
        const idempotencyKey = idempotencyKeyOf(idempotency.scope, idempotency.idempotencyKey);
        if (state.idempotency.has(idempotencyKey)) return err("IDEMPOTENCY_KEY_REUSED");
        if (state.runs.has(run.runId)) return err("RUN_ID_EXISTS");
        if (!(state.runs.size < maxRunsPerSession)) return err("SESSION_LIMIT_EXCEEDED");

        const runValue = cloneData(run);
        const idempotencyValue = cloneData(idempotency);
        const auditValues = cloneData([...auditRecords]);
        const movements = runMovements(runValue);
        const runBytes = estimateBytes(runValue);
        const idempotencyBytes = estimateBytes(idempotencyValue);
        const auditBytes = sumBytes(auditValues);
        const refusal = auditRefusal(sessionId, auditValues.length);
        if (refusal !== undefined) return err(refusal);
        if (!fitsMovements(movements) || !fitsBytes(runBytes + idempotencyBytes + auditBytes)) {
          return err("CAPACITY_EXCEEDED");
        }

        state.runs.set(runValue.runId, {
          run: runValue,
          bytes: runBytes,
          resultBytes: estimateBytes(runValue.result),
          movements,
          createdAtKey: instantKey(runValue.createdAt) ?? "",
        });
        state.decisions.set(runValue.runId, []);
        state.idempotency.set(idempotencyKey, { value: idempotencyValue, bytes: idempotencyBytes });
        account(state, runBytes + idempotencyBytes, movements);
        appendAudit(sessionId, auditValues, auditBytes);
        return ok(undefined);
      }),

    commitChange: (sessionId, change) =>
      settle(() => {
        const state = sessionStates.get(sessionId);
        const stored = state?.runs.get(change.runId);
        if (!validRunChange(change, stored?.run)) return err("RUN_CHANGE_INVALID");
        if (state === undefined || stored === undefined) return err("RUN_NOT_FOUND");
        if (stored.run.runVersion !== change.expectedRunVersion) return err("VERSION_CONFLICT");
        const idempotencyKey = idempotencyKeyOf(change.idempotency.scope, change.idempotency.idempotencyKey);
        if (state.idempotency.has(idempotencyKey)) return err("IDEMPOTENCY_KEY_REUSED");

        // Prepare. The immutable parts (imports, Rule_Config, creation data) were
        // checked equal, so the stored copies are reused and only the result is copied.
        const result = cloneData(change.nextRun.result);
        const nextRun: ReconciliationRun = { ...stored.run, result, runVersion: change.nextRun.runVersion };
        const resultBytes = estimateBytes(result);
        const runBytes =
          stored.bytes -
          stored.resultBytes +
          resultBytes +
          String(nextRun.runVersion).length -
          String(stored.run.runVersion).length;
        const decisionValues = cloneData([...change.decisions]);
        const idempotencyValue = cloneData(change.idempotency);
        const auditValues = cloneData([...change.auditRecords]);
        const decisionBytes = sumBytes(decisionValues);
        const idempotencyBytes = estimateBytes(idempotencyValue);
        const auditBytes = sumBytes(auditValues);
        const sessionDelta = runBytes - stored.bytes + decisionBytes + idempotencyBytes;
        const refusal = auditRefusal(sessionId, auditValues.length);
        if (refusal !== undefined) return err(refusal);
        if (!fitsBytes(sessionDelta + auditBytes)) return err("CAPACITY_EXCEEDED");

        // Apply.
        state.runs.set(nextRun.runId, { ...stored, run: nextRun, bytes: runBytes, resultBytes });
        const runDecisions = state.decisions.get(nextRun.runId);
        if (runDecisions === undefined) state.decisions.set(nextRun.runId, decisionValues);
        else runDecisions.push(...decisionValues);
        state.idempotency.set(idempotencyKey, { value: idempotencyValue, bytes: idempotencyBytes });
        account(state, sessionDelta, 0);
        appendAudit(sessionId, auditValues, auditBytes);
        return ok(undefined);
      }),
  };

  // ---------------------------------------------------------------- decisions and idempotency

  const decisions: ManualDecisionRepo = {
    list: (sessionId, runId) =>
      settle((): readonly ManualDecision[] => cloneData(sessionStates.get(sessionId)?.decisions.get(runId) ?? [])),
  };

  const idempotency: IdempotencyRepo = {
    get: (sessionId, scope, idempotencyKey) =>
      settle(() => cloneData(sessionStates.get(sessionId)?.idempotency.get(idempotencyKeyOf(scope, idempotencyKey))?.value)),
  };

  // ---------------------------------------------------------------- explanations

  const explanations: ExplanationRepo = {
    get: (sessionId, key) =>
      settle(() => cloneData(sessionStates.get(sessionId)?.explanations.get(explanationKeyOf(key))?.value)),

    put: (sessionId, record) =>
      settle((): Result<void, "SESSION_NOT_FOUND" | "CAPACITY_EXCEEDED"> => {
        const state = sessionStates.get(sessionId);
        if (state === undefined) return err("SESSION_NOT_FOUND");
        const key = explanationKeyOf(record.key);
        const value = cloneData(record);
        const bytes = estimateBytes(value);
        const delta = bytes - (state.explanations.get(key)?.bytes ?? 0);
        if (!fitsBytes(delta)) return err("CAPACITY_EXCEEDED");
        state.explanations.set(key, { value, bytes });
        account(state, delta, 0);
        return ok(undefined);
      }),

    reserveProviderCall: (sessionId, maxCallsPerSession) =>
      settle((): Result<{ readonly callsUsed: number }, "SESSION_NOT_FOUND" | "AI_QUOTA_EXCEEDED"> => {
        const state = sessionStates.get(sessionId);
        if (state === undefined) return err("SESSION_NOT_FOUND");
        if (!(state.providerCalls < maxCallsPerSession)) return err("AI_QUOTA_EXCEEDED");
        state.providerCalls += 1;
        return ok({ callsUsed: state.providerCalls });
      }),
  };

  // ---------------------------------------------------------------- Audit_Log

  const audit: AuditLogRepo = {
    append: (sessionId, record) =>
      settle((): Result<void, AuditAppendErrorCode> => {
        if (!sessionStates.has(sessionId)) return err("SESSION_NOT_FOUND");
        const value = cloneData(record);
        const bytes = estimateBytes(value);
        // Refused, never evicting: a record that cannot be stored is reported to the caller, and no
        // earlier record is dropped (Requirement 16.4).
        const refusal = auditRefusal(sessionId, 1);
        if (refusal !== undefined) return err(refusal);
        if (!fitsBytes(bytes)) {
          refusedAuditRecords += 1;
          return err("CAPACITY_EXCEEDED");
        }
        appendAudit(sessionId, [value], bytes);
        return ok(undefined);
      }),

    canAppend: (sessionId, count) =>
      settle((): Result<void, AuditAppendErrorCode> => {
        if (!sessionStates.has(sessionId)) return err("SESSION_NOT_FOUND");
        const refusal = auditRefusal(sessionId, count);
        return refusal === undefined ? ok(undefined) : err(refusal);
      }),

    list: (sessionId) => settle((): readonly AuditRecord[] => cloneData(auditLogs.get(sessionId)?.records ?? [])),
  };

  return {
    limits,
    usage: () => ({
      activeSessions: sessionStates.size,
      storedMovements,
      storedBytes,
      retainedDeletionRecords: retiredLogs.size,
      storedAuditRecords,
      refusedAuditRecords,
    }),
    sessions,
    imports,
    runs,
    decisions,
    idempotency,
    explanations,
    audit,
  };
}
