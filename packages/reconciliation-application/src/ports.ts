/**
 * Ports of the Application_Layer (Requirements 1.8, 15.1; design §3.6, §5, §6).
 *
 * Every Port is typed only with `@fiscalbridge/financial-contracts` types and
 * TypeScript built-ins, so any adapter (In_Memory_Adapter in P0, PostgreSQL_Adapter
 * in P1) can implement it without depending on this package's internals.
 *
 * Conventions for every repository Port:
 *
 * - **Session scoping (Requirement 14.2).** Every method takes the Demo_Session ID
 *   as its first argument and only ever reads or writes that session's data. Run
 *   data is additionally keyed by Run ID. A record of another session is reported
 *   exactly like a missing record (`undefined`, `RUN_NOT_FOUND`), so callers can
 *   answer with the same 404 (Requirement 14.3).
 * - **Async, errors as values.** Methods return Promises so a database adapter can
 *   implement them. Expected conditions are `Result` error codes, never thrown.
 *   A failed write leaves all stored data unchanged.
 * - **Validated values.** Arguments are already-validated contract values. Values
 *   returned by reads are equal (deep-equal) to what was written; adapters that
 *   deserialize (P1) validate with the contract schema before returning them
 *   (Requirement 3.6).
 * - **Ordering.** Lists are returned in insertion order unless stated otherwise.
 * - **Policy vs. enforcement.** Per-session limits (20 imports, 20 runs,
 *   Requirement 14.7) and the AI quota (Requirement 10.11) are policy values chosen
 *   by the use cases and passed in; the adapter checks them in the same atomic step
 *   as the write, so concurrent requests cannot exceed them. Process-wide
 *   Capacity_Limits (Requirements 14.9, 15.7) are adapter configuration and are
 *   reported as `CAPACITY_EXCEEDED`.
 * - **Atomic run changes (Requirements 8.11-8.14, 15.3).** All records of one run
 *   state change (run, Manual_Decisions, Audit_Log records, idempotency record) are
 *   written by one `RunRepo.commitChange` call that first checks the expected
 *   Run_Version, then stores everything or nothing. The In_Memory_Adapter applies it
 *   synchronously inside one call (single process only, Requirement 8.13); the
 *   PostgreSQL_Adapter uses one transaction (Requirement 20.8).
 */
import type {
  AuditRecord,
  DemoSessionId,
  ExplanationCacheKey,
  ExplanationRecord,
  IdempotencyRecord,
  IdempotencyScope,
  ImportDedupeKey,
  ImportId,
  ImportRecord,
  ManualDecision,
  ReconciliationRun,
  Result,
  SessionRecord,
} from "@fiscalbridge/financial-contracts";

// ---------------------------------------------------------------- time and identifiers

/** Source of the current time. The only way time enters the Application_Layer. */
export interface ClockPort {
  /** Current instant as an ISO 8601 UTC timestamp, e.g. `2026-12-04T17:00:00.000Z`. */
  nowUtc(): string;
}

/** Source of random identifiers. The only way randomness enters the Application_Layer. */
export interface IdGeneratorPort {
  /**
   * A new Demo_Session ID satisfying `DemoSessionIdSchema`. Production
   * implementations must draw at least 128 random bits (Requirement 14.1).
   */
  sessionId(): string;
  /**
   * A new record identifier satisfying the contracts identifier grammar
   * (`RecordIdSchema`, `ImportIdSchema`, `RunIdSchema`). Used for audit records,
   * stored imports and Reconciliation_Run IDs. Never repeats within a process.
   */
  recordId(): string;
}

// ---------------------------------------------------------------- Demo_Sessions

export type SessionCreateErrorCode = "SESSION_EXISTS" | "CAPACITY_EXCEEDED";
export type SessionTouchErrorCode = "SESSION_NOT_FOUND";
export type SessionDeleteErrorCode = "SESSION_ACTIVE";

/** Erasure of one Demo_Session (Requirements 14.5, 14.6). */
export interface SessionDeletion {
  /**
   * The single deletion Audit_Log record, appended under the deleted session's ID
   * after its data is erased. It holds only the Requirement 16.1 fields.
   */
  readonly auditRecord: AuditRecord;
  /**
   * Retention sweep guard: when set, delete only if the session's
   * `lastActivityAt` is at or before this UTC timestamp, else `SESSION_ACTIVE`
   * and nothing changes. Leave unset for a user-requested "Delete my data".
   */
  readonly onlyIfInactiveSince?: string;
}

/** Demo_Sessions and session-wide erasure. */
export interface SessionRepo {
  /**
   * Stores a new session. `SESSION_EXISTS` when the ID is already stored;
   * `CAPACITY_EXCEEDED` when Max_Active_Sessions is reached (Requirement 14.9).
   */
  create(session: SessionRecord): Promise<Result<SessionRecord, SessionCreateErrorCode>>;
  get(sessionId: DemoSessionId): Promise<SessionRecord | undefined>;
  /** Sets `lastActivityAt` to `at` (a UTC timestamp from the ClockPort). */
  touch(sessionId: DemoSessionId, at: string): Promise<Result<SessionRecord, SessionTouchErrorCode>>;
  /**
   * IDs of sessions whose `lastActivityAt` is at or before `cutoff` (compared as
   * instants), ordered by `lastActivityAt` then session ID. Drives the Session_TTL
   * sweeper (Requirement 14.5).
   */
  listInactiveSince(cutoff: string): Promise<readonly DemoSessionId[]>;
  /**
   * Atomically erases every record of the session in every repository (session,
   * imports, runs, Manual_Decisions, idempotency records, cached Explanations, AI
   * call counter, Audit_Log records), then appends `deletion.auditRecord`. This is
   * the only operation that deletes Audit_Log records (Requirement 16.3). Deleting
   * an unknown session still appends the record. An adapter bounds how many such
   * deletion records it keeps for erased sessions and drops the oldest first, so
   * session churn cannot grow the Audit_Log without limit (the In_Memory_Adapter:
   * `maxRetainedDeletionRecords`). Records of live sessions are never dropped.
   */
  deleteSessionData(sessionId: DemoSessionId, deletion: SessionDeletion): Promise<Result<void, SessionDeleteErrorCode>>;
}

// ---------------------------------------------------------------- Import_Results

export type ImportInsertErrorCode = "SESSION_NOT_FOUND" | "IMPORT_ID_EXISTS" | "SESSION_LIMIT_EXCEEDED" | "CAPACITY_EXCEEDED";

export interface ImportInsertOptions {
  /** Most imports the session may hold (use-case policy, Requirement 14.7). */
  readonly maxImportsPerSession: number;
  /**
   * Audit_Log records stored in the same atomic step, only when the import is
   * created (nothing is stored when an existing one is returned). When they do
   * not fit the Audit_Log limits (Requirement 16.4) nothing is stored and the
   * error is `SESSION_LIMIT_EXCEEDED` or `CAPACITY_EXCEEDED`.
   */
  readonly auditRecords?: readonly AuditRecord[];
}

export interface ImportInsertOutcome {
  /** The stored record: the new one, or the existing one with the same dedupe key. */
  readonly record: ImportRecord;
  /** False when an existing Import_Result was returned (Requirement 5.11). */
  readonly created: boolean;
}

/** Stored Import_Results of a Demo_Session. */
export interface ImportResultRepo {
  /**
   * Stores `record` unless the session already holds an import with the same
   * `ImportDedupeKey` (profile source, file content hash, profile fingerprint,
   * Account_Scope_ID), in which case the existing record is returned with
   * `created: false` and nothing is written (Requirement 5.11). Checks, in order:
   * session exists → existing dedupe key → `IMPORT_ID_EXISTS` →
   * `SESSION_LIMIT_EXCEEDED` → `CAPACITY_EXCEEDED` (Max_Stored_Movements, the
   * stored-bytes limit or room for `options.auditRecords`, Requirements 14.9, 15.7, 16.4).
   */
  insert(
    sessionId: DemoSessionId,
    record: ImportRecord,
    options: ImportInsertOptions,
  ): Promise<Result<ImportInsertOutcome, ImportInsertErrorCode>>;
  get(sessionId: DemoSessionId, importId: ImportId): Promise<ImportRecord | undefined>;
  findByDedupeKey(sessionId: DemoSessionId, key: ImportDedupeKey): Promise<ImportRecord | undefined>;
  count(sessionId: DemoSessionId): Promise<number>;
}

// ---------------------------------------------------------------- Reconciliation_Runs

/** Records written together when a Reconciliation_Run is created. */
export interface RunCreation {
  /** The new run, with `runVersion` 0 (Requirement 14.4: it holds its own import copies). */
  readonly run: ReconciliationRun;
  /** Scope `create_run`; outcome `{ runId: run.runId, runVersion: 0 }` (Requirement 15.6). */
  readonly idempotency: IdempotencyRecord;
  /** Audit_Log records of the creation (Requirement 16.1). */
  readonly auditRecords: readonly AuditRecord[];
  /** Most runs the session may hold (use-case policy, Requirement 14.7). */
  readonly maxRunsPerSession: number;
}

export type RunCreateErrorCode =
  | "RUN_CHANGE_INVALID"
  | "SESSION_NOT_FOUND"
  | "IDEMPOTENCY_KEY_REUSED"
  | "RUN_ID_EXISTS"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

/**
 * Records written together by one Manual_Decision (design §5, steps 4-6). The
 * caller has already applied the transition; the adapter only checks versions
 * and stores.
 */
export interface RunChange {
  readonly runId: string;
  /** The Run_Version the decision was based on. */
  readonly expectedRunVersion: number;
  /**
   * The run after the change: same `runId`, `runVersion` = `expectedRunVersion` + 1,
   * same imports, Rule_Config and creation data; only `result` and `runVersion` differ.
   */
  readonly nextRun: ReconciliationRun;
  /** Manual_Decisions to append, each with `expectedRunVersion` equal to the change's. */
  readonly decisions: readonly ManualDecision[];
  /** Audit_Log records of the change. */
  readonly auditRecords: readonly AuditRecord[];
  /** Scope `manual_decision` for `runId`; outcome carries the new Run_Version. */
  readonly idempotency: IdempotencyRecord;
}

export type RunCommitErrorCode =
  | "RUN_CHANGE_INVALID"
  | "RUN_NOT_FOUND"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_KEY_REUSED"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

/** Reconciliation_Runs of a Demo_Session, with atomic version-checked writes. */
export interface RunRepo {
  get(sessionId: DemoSessionId, runId: string): Promise<ReconciliationRun | undefined>;
  /** Runs of the session ordered by `createdAt`, then Run ID. */
  list(sessionId: DemoSessionId): Promise<readonly ReconciliationRun[]>;
  count(sessionId: DemoSessionId): Promise<number>;
  /**
   * Stores the run, its idempotency record and its audit records as one atomic
   * step. Checks, in order: `RUN_CHANGE_INVALID` (run version not 0, idempotency
   * scope not `create_run` or outcome not this run) → `SESSION_NOT_FOUND` →
   * `IDEMPOTENCY_KEY_REUSED` (the key was stored meanwhile; re-read it with
   * `IdempotencyRepo.get` to replay or report `IDEMPOTENCY_KEY_CONFLICT`) →
   * `RUN_ID_EXISTS` → `SESSION_LIMIT_EXCEEDED` → `CAPACITY_EXCEEDED`.
   */
  create(sessionId: DemoSessionId, creation: RunCreation): Promise<Result<void, RunCreateErrorCode>>;
  /**
   * Applies one state change atomically (Requirements 8.11, 15.3). Checks, in
   * order: `RUN_CHANGE_INVALID` (the `RunChange` preconditions above, or an
   * idempotency scope other than `manual_decision` for `runId`) → `RUN_NOT_FOUND`
   * (also for another session's run) → `VERSION_CONFLICT` (stored Run_Version ≠
   * `expectedRunVersion`) → `IDEMPOTENCY_KEY_REUSED` → `CAPACITY_EXCEEDED`. On
   * success it replaces the run, appends the decisions and audit records and
   * stores the idempotency record; on any error it writes nothing. Of several
   * concurrent changes with the same `expectedRunVersion`, exactly one succeeds
   * and the others get `VERSION_CONFLICT` (Requirement 8.14).
   */
  commitChange(sessionId: DemoSessionId, change: RunChange): Promise<Result<void, RunCommitErrorCode>>;
}

// ---------------------------------------------------------------- Manual_Decisions

/**
 * Manual_Decisions of a run, read-only. They are written only by
 * `RunRepo.commitChange`, together with the run change they caused, and never
 * modified or removed except by session erasure (Requirement 8.8).
 */
export interface ManualDecisionRepo {
  /** Decisions of the run in the order they were committed. */
  list(sessionId: DemoSessionId, runId: string): Promise<readonly ManualDecision[]>;
}

// ---------------------------------------------------------------- idempotency

/**
 * Processed Idempotency_Keys, read-only. Records are written only by
 * `RunRepo.create` and `RunRepo.commitChange`, in the same atomic step as the
 * change, so a stored key always matches a stored outcome (Requirements 8.12, 9.2).
 */
export interface IdempotencyRepo {
  get(sessionId: DemoSessionId, scope: IdempotencyScope, idempotencyKey: string): Promise<IdempotencyRecord | undefined>;
}

// ---------------------------------------------------------------- Explanations

export type ExplanationPutErrorCode = "SESSION_NOT_FOUND" | "CAPACITY_EXCEEDED";
export type ProviderCallReserveErrorCode = "SESSION_NOT_FOUND" | "AI_QUOTA_EXCEEDED";

/** Session-scoped Explanation cache and LLM call counter (Requirements 10.10, 10.11). */
export interface ExplanationRepo {
  /** The cached Explanation for `key` in this session only; never another session's. */
  get(sessionId: DemoSessionId, key: ExplanationCacheKey): Promise<ExplanationRecord | undefined>;
  /** Stores or replaces the entry for `record.key`. */
  put(sessionId: DemoSessionId, record: ExplanationRecord): Promise<Result<void, ExplanationPutErrorCode>>;
  /**
   * Atomically counts one LLM_Provider call for the session when fewer than
   * `maxCallsPerSession` were counted, returning the new count; otherwise
   * `AI_QUOTA_EXCEEDED` and the count is unchanged.
   */
  reserveProviderCall(
    sessionId: DemoSessionId,
    maxCallsPerSession: number,
  ): Promise<Result<{ readonly callsUsed: number }, ProviderCallReserveErrorCode>>;
}

// ---------------------------------------------------------------- Audit_Log

/**
 * `SESSION_LIMIT_EXCEEDED`: the session holds its most Audit_Log records.
 * `CAPACITY_EXCEEDED`: the process-wide record or byte limit is reached.
 * Either way nothing is stored and no earlier record is dropped (Requirement 16.4).
 */
export type AuditAppendErrorCode = "SESSION_NOT_FOUND" | "SESSION_LIMIT_EXCEEDED" | "CAPACITY_EXCEEDED";

/**
 * Append-only Audit_Log (Requirement 16.3): append and read only. Records are
 * removed solely by `SessionRepo.deleteSessionData` (retention or user request).
 */
export interface AuditLogRepo {
  append(sessionId: DemoSessionId, record: AuditRecord): Promise<Result<void, AuditAppendErrorCode>>;
  /**
   * Whether `count` more records would be accepted now, without writing. A use
   * case calls it before it does costly or state-changing work that it cannot
   * undo, so the operation is refused first. The answer can be stale by the time
   * of the write; writes that store state together with their records
   * (`runs.create`, `runs.commitChange`, `imports.insert`) check again atomically.
   */
  canAppend(sessionId: DemoSessionId, count: number): Promise<Result<void, AuditAppendErrorCode>>;
  /** Records of the session in append order. */
  list(sessionId: DemoSessionId): Promise<readonly AuditRecord[]>;
}

// ---------------------------------------------------------------- aggregate

/**
 * Every persistence Port. One adapter object implements all of them because
 * `RunRepo.commitChange` and `SessionRepo.deleteSessionData` write across stores
 * atomically. The shared adapter contract suite (task 9.3) runs against this shape.
 */
export interface PersistencePorts {
  readonly sessions: SessionRepo;
  readonly imports: ImportResultRepo;
  readonly runs: RunRepo;
  readonly decisions: ManualDecisionRepo;
  readonly idempotency: IdempotencyRepo;
  readonly explanations: ExplanationRepo;
  readonly audit: AuditLogRepo;
}
