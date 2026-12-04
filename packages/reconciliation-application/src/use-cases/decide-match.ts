/**
 * `approveMatch`, `rejectMatch` and `reverseMatch` use cases (Requirements 8.3,
 * 8.4, 8.8, 8.11, 8.12, 8.13, 9.1, 9.2, 9.3, 9.5, 9.7, 9.8, 16.1, 16.2; design §5).
 *
 * The three share one core. Steps, stopping at the first failure so identical
 * input always yields the same code:
 *
 * 1. Boundary checks: Demo_Session ID → `SESSION_ID_INVALID` (not audited:
 *    without a valid session there is no Audit_Log scope); Idempotency_Key
 *    (UUID) → `IDEMPOTENCY_KEY_INVALID`; Run ID → `RUN_ID_INVALID`; Match ID →
 *    `MATCH_ID_INVALID`; expected Run_Version (non-negative safe integer) →
 *    `RUN_VERSION_INVALID`; reason not a string → `REASON_INVALID`.
 * 2. Per-run mutex: the remaining steps run one at a time per
 *    (Demo_Session, Run ID) within this process (Requirement 8.13). The adapter
 *    also checks the expected Run_Version atomically, which is the guarantee
 *    across processes (P1).
 * 3. Idempotency_Key, checked before the Run_Version (Requirement 8.12): the
 *    payload hash is the canonical-JSON SHA-256 of
 *    `{ kind, runId, matchId, reason (trimmed), expectedRunVersion }`. A stored
 *    key with an equal hash replays the original outcome even when later
 *    decisions have moved the Run_Version on (Requirement 9.2); a different
 *    hash is `IDEMPOTENCY_KEY_CONFLICT` (Requirement 9.5).
 * 4. Run of this session → `RUN_NOT_FOUND` (another session's run is reported
 *    the same way, Requirement 14.3); expected Run_Version equal to the stored
 *    one, else the key is re-read as in step 7 (the step 3 read may predate a
 *    commit of this same decision by another writer): a stored key replays or
 *    conflicts as in step 3, otherwise `VERSION_CONFLICT` (Requirement 8.11).
 * 5. Reason: 1 to 500 characters after trimming (Requirements 9.1, 9.8) → else
 *    `REASON_INVALID`. Required for every kind. The trimmed text is stored.
 * 6. `applyDecision` (reconciliation-core) → `MATCH_NOT_FOUND`,
 *    `INVALID_TRANSITION` or `MOVEMENT_ALREADY_RECONCILED` with no state change
 *    (Requirements 8.3, 8.4, 9.7). Amounts, Evidence and movements are never
 *    changed and no adjusting movement is created (Requirement 9.3).
 * 7. `RunRepo.commitChange` stores, as one atomic step, the run with Run_Version
 *    + 1 and the new Reconciliation_Result (imports, Rule_Config and creation
 *    data untouched), the Manual_Decision (actor = Demo_Session ID hash,
 *    Clock_Port timestamp, expected Run_Version, Idempotency_Key, trimmed reason),
 *    the success Audit_Log records and the idempotency record. If another
 *    writer won meanwhile (`VERSION_CONFLICT` or `IDEMPOTENCY_KEY_REUSED` from
 *    the adapter), the key is re-read: a stored key replays or conflicts as in
 *    step 3, otherwise the outcome is `VERSION_CONFLICT`.
 *
 * ## Replay
 *
 * A replay returns `replayed: true`, the Run_Version and Manual_Decision the
 * original call produced, the run as currently stored (which may include later
 * decisions) and no transitions (the Match_Status changes were reported by the
 * original call and are not stored separately). Nothing is written except one
 * `DECISION_REPLAYED` audit record.
 *
 * ## Audit (Requirements 16.1, 16.2)
 *
 * Action `approve_match`, `reject_match` or `reverse_match`; actor the
 * Demo_Session ID hash; only the Requirement 16.1 fields. `entityIds` starts
 * with the Run ID and the Match ID once both are valid. A success writes one
 * `OK` record plus, when sibling Matches changed, `MATCH_SUPERSEDED` and
 * `MATCH_RESTORED` records listing the affected Match IDs (in chunks that fit
 * `MAX_RECORD_ENTITY_IDS`), all with the new Run_Version and all inside the
 * atomic commit. A failure appends one record with the error code (and the
 * current Run_Version once the run is loaded); that append touches only the
 * Audit_Log, never run state. An append that fails because the session no
 * longer exists turns the outcome into `SESSION_NOT_FOUND`.
 *
 * Explanations play no part here: a decision is driven only by the user's
 * request and the stored Reconciliation_Result (Requirement 10.8).
 *
 * A Port that violates its contract (inconsistent stored run, invalid audit or
 * idempotency record, `RUN_CHANGE_INVALID`) is a programmer error and throws.
 */
import {
  AuditRecordSchema,
  CONTRACT_VERSION,
  CountSchema,
  DemoSessionIdSchema,
  IdempotencyKeySchema,
  IdempotencyRecordSchema,
  MAX_RECORD_ENTITY_IDS,
  ManualDecisionSchema,
  MatchIdSchema,
  ReasonSchema,
  RunIdSchema,
  canonicalHash,
  err,
  isUtcTimestamp,
  ok,
  validate,
  type AuditAction,
  type AuditRecord,
  type DemoSessionId,
  type IdempotencyRecord,
  type IdempotencyScope,
  type ManualDecision,
  type ReconciliationRun,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { applyDecision, type MatchTransition, type TransitionDecisionKind } from "@fiscalbridge/reconciliation-core";
import type { AuditLogRepo, ClockPort, IdGeneratorPort, IdempotencyRepo, ManualDecisionRepo, RunRepo } from "../ports.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { sessionActorHash } from "./session.js";

/** Audit outcome code of a retried decision that returned its original outcome (Requirement 9.2). */
export const DECISION_REPLAYED = "DECISION_REPLAYED";
/** Audit outcome code listing Pending_Review Matches superseded by an approval (Requirement 8.5). */
export const MATCH_SUPERSEDED = "MATCH_SUPERSEDED";
/** Audit outcome code listing Superseded Matches restored by a Reversal (Requirement 8.9). */
export const MATCH_RESTORED = "MATCH_RESTORED";

/** Process-wide per-run locks used when the caller injects none. */
const PROCESS_RUN_LOCKS = new KeyedMutex();

/** Ports needed by the decision use cases. */
export interface DecideMatchDeps {
  readonly runs: RunRepo;
  readonly decisions: ManualDecisionRepo;
  readonly idempotency: IdempotencyRepo;
  readonly audit: AuditLogRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  /**
   * Per-run lock table. Defaults to one table shared by the whole process; the
   * composition root may pass its own. Callers that share runs must share locks.
   */
  readonly locks?: KeyedMutex;
}

/** A decision request. Strings are untrusted and validated here. */
export interface DecideMatchInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly matchId: string;
  /** 1 to 500 characters after trimming. */
  readonly reason: string;
  /** The Run_Version the user saw (Requirement 8.11). */
  readonly expectedRunVersion: number;
  /** Client-supplied UUID identifying this logical decision (Requirement 9.2). */
  readonly idempotencyKey: string;
}

export interface DecideMatchOutput {
  /** The run as stored: after this decision, or (replay) as currently stored. */
  readonly run: ReconciliationRun;
  /** Run_Version produced by this decision (for a replay, by the original call). */
  readonly runVersion: number;
  /** The recorded Manual_Decision (for a replay, the original one). */
  readonly decision: ManualDecision;
  /** Every Match_Status change, ordered by Match ID. Empty for a replay. */
  readonly transitions: readonly MatchTransition[];
  /** True when the Idempotency_Key was already processed and nothing changed. */
  readonly replayed: boolean;
}

export type DecideMatchErrorCode =
  | "SESSION_ID_INVALID"
  | "IDEMPOTENCY_KEY_INVALID"
  | "RUN_ID_INVALID"
  | "MATCH_ID_INVALID"
  | "RUN_VERSION_INVALID"
  | "REASON_INVALID"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "RUN_NOT_FOUND"
  | "VERSION_CONFLICT"
  | "MATCH_NOT_FOUND"
  | "INVALID_TRANSITION"
  | "MOVEMENT_ALREADY_RECONCILED"
  | "SESSION_NOT_FOUND"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

type DecideMatchResult = Result<DecideMatchOutput, DecideMatchErrorCode>;

const AUDIT_ACTION: Readonly<Record<TransitionDecisionKind, AuditAction>> = Object.freeze({
  approve: "approve_match",
  reject: "reject_match",
  reverse: "reverse_match",
});

// ---------------------------------------------------------------- helpers

function nowUtc(clock: ClockPort): string {
  const now = clock.nowUtc();
  if (!isUtcTimestamp(now)) {
    throw new TypeError("ClockPort.nowUtc() must return an ISO 8601 UTC timestamp");
  }
  return now;
}

/** Per-request context: the session, the decision kind and the entity IDs known so far. */
interface DecisionContext {
  readonly deps: DecideMatchDeps;
  readonly sessionId: DemoSessionId;
  readonly kind: TransitionDecisionKind;
  entityIds: readonly string[];
  /** Current Run_Version once the run is loaded. */
  runVersion?: number;
}

function auditRecord(
  context: DecisionContext,
  outcomeCode: string,
  runVersion: number | undefined,
  entityIds: readonly string[] = context.entityIds,
): AuditRecord {
  const checked = validate(AuditRecordSchema, {
    recordId: context.deps.ids.recordId(),
    timestamp: nowUtc(context.deps.clock),
    actor: sessionActorHash(context.sessionId),
    action: AUDIT_ACTION[context.kind],
    entityIds: [...entityIds],
    ...(runVersion === undefined ? {} : { runVersion }),
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Decision audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

/** Audits a failure and returns it (or `SESSION_NOT_FOUND` when the session is gone). */
async function fail(context: DecisionContext, code: DecideMatchErrorCode): Promise<DecideMatchResult> {
  const appended = await context.deps.audit.append(context.sessionId, auditRecord(context, code, context.runVersion));
  return appended.ok ? err(code) : err(appended.error);
}

/** Replays a stored decision with an equal payload, or reports `IDEMPOTENCY_KEY_CONFLICT`. */
async function replay(
  context: DecisionContext,
  record: IdempotencyRecord,
  payloadHash: string,
): Promise<DecideMatchResult> {
  if (record.payloadHash !== payloadHash) return fail(context, "IDEMPOTENCY_KEY_CONFLICT");
  const { runId, runVersion } = record.outcome;
  const [run, decisions] = await Promise.all([
    context.deps.runs.get(context.sessionId, runId),
    context.deps.decisions.list(context.sessionId, runId),
  ]);
  const decision = decisions.find((candidate) => candidate.idempotencyKey === record.idempotencyKey);
  // The key, the run change and the decision are stored atomically and erased
  // only together with the whole session, so a missing one means the session
  // was erased meanwhile.
  if (run === undefined || decision === undefined) return err("SESSION_NOT_FOUND");
  const appended = await context.deps.audit.append(context.sessionId, auditRecord(context, DECISION_REPLAYED, runVersion));
  return appended.ok ? ok({ run, runVersion, decision, transitions: [], replayed: true }) : err(appended.error);
}

/**
 * Resolves a detected version conflict. The key read of step 3 may predate
 * another writer's commit (another process, or a caller with other locks), and
 * that writer may have been this same logical decision. So the key is re-read:
 * a stored key replays or conflicts as in step 3, otherwise `VERSION_CONFLICT`.
 */
async function resolveVersionConflict(
  context: DecisionContext,
  scope: IdempotencyScope,
  idempotencyKey: string,
  payloadHash: string,
): Promise<DecideMatchResult> {
  const winner = await context.deps.idempotency.get(context.sessionId, scope, idempotencyKey);
  return winner === undefined ? fail(context, "VERSION_CONFLICT") : replay(context, winner, payloadHash);
}

/** Canonical-JSON SHA-256 of the semantic request payload (the key itself excluded). */
function payloadHashOf(
  kind: TransitionDecisionKind,
  runId: string,
  matchId: string,
  reason: string,
  expectedRunVersion: number,
): string {
  const hash = canonicalHash({ kind, runId, matchId, reason, expectedRunVersion });
  if (!hash.ok) throw new TypeError(`Decision payload cannot be hashed: ${hash.error}`);
  return hash.value;
}

/** Splits `ids` into chunks that fit one audit record next to `prefix`. */
function chunked(prefix: readonly string[], ids: readonly string[]): string[][] {
  const size = MAX_RECORD_ENTITY_IDS - prefix.length;
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += size) {
    chunks.push([...prefix, ...ids.slice(start, start + size)]);
  }
  return chunks;
}

/** Success audit records: `OK`, then superseded and restored Match IDs. */
function successAuditRecords(
  context: DecisionContext,
  transitions: readonly MatchTransition[],
  runVersion: number,
): AuditRecord[] {
  const records = [auditRecord(context, "OK", runVersion)];
  const byCause = (cause: MatchTransition["cause"]): string[] =>
    transitions.filter((transition) => transition.cause === cause).map((transition) => transition.matchId);
  for (const [cause, code] of [
    ["supersede", MATCH_SUPERSEDED],
    ["restore", MATCH_RESTORED],
  ] as const) {
    for (const entityIds of chunked(context.entityIds, byCause(cause))) {
      records.push(auditRecord(context, code, runVersion, entityIds));
    }
  }
  return records;
}

// ---------------------------------------------------------------- shared core

async function decideMatch(
  kind: TransitionDecisionKind,
  deps: DecideMatchDeps,
  input: DecideMatchInput,
): Promise<DecideMatchResult> {
  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const sessionId = session.value;
  const context: DecisionContext = { deps, sessionId, kind, entityIds: [] };

  const key = validate(IdempotencyKeySchema, input.idempotencyKey);
  if (!key.ok) return fail(context, "IDEMPOTENCY_KEY_INVALID");
  const runId = validate(RunIdSchema, input.runId);
  if (!runId.ok) return fail(context, "RUN_ID_INVALID");
  const matchId = validate(MatchIdSchema, input.matchId);
  if (!matchId.ok) return fail(context, "MATCH_ID_INVALID");
  context.entityIds = [runId.value, matchId.value];
  const expected = validate(CountSchema, input.expectedRunVersion);
  if (!expected.ok) return fail(context, "RUN_VERSION_INVALID");
  const rawReason: unknown = input.reason;
  if (typeof rawReason !== "string") return fail(context, "REASON_INVALID");
  const reason = rawReason.trim();

  const lockKey = JSON.stringify([sessionId, runId.value]);
  const locks = deps.locks ?? PROCESS_RUN_LOCKS;
  return locks.runExclusive(lockKey, async () => {
    const scope: IdempotencyScope = { operation: "manual_decision", runId: runId.value };
    const payloadHash = payloadHashOf(kind, runId.value, matchId.value, reason, expected.value);

    // 3. Idempotency_Key first (Requirement 8.12).
    const processed = await deps.idempotency.get(sessionId, scope, key.value);
    if (processed !== undefined) return replay(context, processed, payloadHash);

    // 4. Run and expected Run_Version (Requirement 8.11).
    const run = await deps.runs.get(sessionId, runId.value);
    if (run === undefined) return fail(context, "RUN_NOT_FOUND");
    context.runVersion = run.runVersion;
    if (run.runVersion !== expected.value) {
      return resolveVersionConflict(context, scope, key.value, payloadHash);
    }

    // 5. Reason (Requirements 9.1, 9.8).
    if (!validate(ReasonSchema, reason).ok) return fail(context, "REASON_INVALID");

    // 6. Transition (Requirements 8.2-8.9, 9.3, 9.7).
    const applied = applyDecision(
      run.result,
      { kind, matchId: matchId.value },
      { bank: run.bankImport.movements, ledger: run.ledgerImport.movements },
    );
    if (!applied.ok) {
      if (applied.error === "MOVEMENTS_MISMATCH") {
        throw new TypeError("RunRepo returned a run whose result does not match its imported movements");
      }
      return fail(context, applied.error);
    }

    // 7. Atomic commit (Requirements 8.11, 15.3).
    const nextVersion = run.runVersion + 1;
    const timestamp = nowUtc(deps.clock);
    const nextRun: ReconciliationRun = { ...run, runVersion: nextVersion, result: applied.value.result };
    const decision = validate(ManualDecisionSchema, {
      contractVersion: CONTRACT_VERSION,
      kind,
      matchId: matchId.value,
      reason,
      actor: sessionActorHash(sessionId),
      timestamp,
      expectedRunVersion: run.runVersion,
      idempotencyKey: key.value,
    });
    if (!decision.ok) throw new TypeError("Manual_Decision built by decideMatch is invalid");
    const idempotency = validate(IdempotencyRecordSchema, {
      scope,
      idempotencyKey: key.value,
      payloadHash,
      outcome: { runId: runId.value, runVersion: nextVersion, entityIds: [matchId.value] },
      recordedAt: timestamp,
    });
    if (!idempotency.ok) throw new TypeError("Decision idempotency record is invalid");

    const committed = await deps.runs.commitChange(sessionId, {
      runId: runId.value,
      expectedRunVersion: run.runVersion,
      nextRun,
      decisions: [decision.value],
      auditRecords: successAuditRecords(context, applied.value.transitions, nextVersion),
      idempotency: idempotency.value,
    });
    if (committed.ok) {
      return ok({
        run: nextRun,
        runVersion: nextVersion,
        decision: decision.value,
        transitions: applied.value.transitions,
        replayed: false,
      });
    }
    switch (committed.error) {
      case "VERSION_CONFLICT":
      case "IDEMPOTENCY_KEY_REUSED":
        // Another writer (another process, or a caller with other locks) won.
        return resolveVersionConflict(context, scope, key.value, payloadHash);
      case "RUN_NOT_FOUND":
      case "SESSION_LIMIT_EXCEEDED":
      case "CAPACITY_EXCEEDED":
        return fail(context, committed.error);
      case "RUN_CHANGE_INVALID":
        throw new TypeError("RunRepo.commitChange rejected a run change built by decideMatch");
    }
  });
}

// ---------------------------------------------------------------- use cases

/** Approves a Pending_Review Match: Manually_Reconciled, siblings Superseded (Requirements 8.2, 8.5, 9.1). */
export function approveMatch(deps: DecideMatchDeps, input: DecideMatchInput): Promise<DecideMatchResult> {
  return decideMatch("approve", deps, input);
}

/** Rejects a Pending_Review Match (Requirements 8.2, 9.1). */
export function rejectMatch(deps: DecideMatchDeps, input: DecideMatchInput): Promise<DecideMatchResult> {
  return decideMatch("reject", deps, input);
}

/**
 * Reverses an Auto_Reconciled or Manually_Reconciled Match: Reversed, the Match,
 * its Evidence and earlier decisions kept, freed superseded Matches restored
 * (Requirements 8.8, 8.9, 9.1).
 */
export function reverseMatch(deps: DecideMatchDeps, input: DecideMatchInput): Promise<DecideMatchResult> {
  return decideMatch("reverse", deps, input);
}
