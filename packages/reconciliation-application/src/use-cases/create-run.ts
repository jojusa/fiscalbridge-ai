/**
 * `createRun` use case (Requirements 6.21, 14.4, 14.7, 15.6, 16.1, 16.2, 3.6;
 * design §3.6, §5, §6).
 *
 * Creates one Reconciliation_Run from a bank import and a ledger import of the
 * same Demo_Session. Steps, stopping at the first failure so identical input
 * always yields the same code:
 *
 * 1. Demo_Session ID shape → `SESSION_ID_INVALID`. Not audited: without a valid
 *    session there is no Audit_Log scope.
 * 2. Idempotency_Key (UUID) → `IDEMPOTENCY_KEY_INVALID`.
 * 3. Import ID shapes → `IMPORT_ID_INVALID`.
 * 4. Rule_Config (`checkRuleConfig` against the process Currency_Table,
 *    Requirement 3.6) → `RULE_CONFIG_INVALID`. When omitted, the default
 *    Rule_Config for the Currency_Table is used (Requirement 6.12).
 * 5. Idempotency (Requirement 15.6), checked before anything that depends on
 *    stored state: the payload hash is the canonical-JSON SHA-256 of
 *    `{ bankImportId, ledgerImportId, ruleConfig }` with the effective
 *    Rule_Config in its JSON form, so omitting the Rule_Config and sending the
 *    default one are the same payload. A stored key with an equal hash replays
 *    the existing run (`created: false`, no new run); a different hash is
 *    `IDEMPOTENCY_KEY_CONFLICT`.
 * 6. Both imports from this session → `IMPORT_NOT_FOUND` (another session's
 *    import is reported the same way, Requirement 14.3); the bank import must be
 *    a bank import and the ledger import a ledger import →
 *    `IMPORT_SOURCE_MISMATCH`; equal Account_Scope_IDs →
 *    `ACCOUNT_SCOPE_MISMATCH` (Requirement 6.21).
 * 7. Per-session run limit (Requirement 14.7) → `SESSION_LIMIT_EXCEEDED`. This
 *    pre-check avoids reconciling for nothing; the RunRepo re-checks it in the
 *    same atomic step as the write.
 * 8. `reconcile` → `DUPLICATE_MOVEMENT_ID` or `MOVEMENT_INVALID`.
 * 9. `RunRepo.create` stores the run (Run_Version 0, immutable deep copies of
 *    both Import_Results and of the Rule_Config, Requirement 14.4), the
 *    idempotency record and the success audit record in one atomic step. A
 *    concurrent request with the same key that won the race makes it return
 *    `IDEMPOTENCY_KEY_REUSED`; the stored record is then re-read and replayed or
 *    reported as `IDEMPOTENCY_KEY_CONFLICT`, exactly as in step 5.
 *
 * ## Audit (Requirements 16.1, 16.2)
 *
 * Every outcome after step 1 produces one `create_run` Audit_Log record with
 * only the Requirement 16.1 fields. `entityIds` holds the run ID first (when a
 * run exists) followed by the requested import IDs once their shape is valid;
 * `runVersion` is 0 for a created or replayed run; `outcomeCode` is `OK`,
 * `RUN_CREATION_REPLAYED` or the error code. The success record is written by
 * `RunRepo.create` together with the run; every other record is appended
 * afterwards. An append that fails because the session no longer exists turns
 * the outcome into `SESSION_NOT_FOUND`, as in `importMovements`.
 *
 * A Port that violates its contract (invalid run ID from the
 * ID_Generator_Port, repeated run ID, invalid audit or idempotency record) is a
 * programmer error and throws.
 */
import {
  AuditRecordSchema,
  CONTRACT_VERSION,
  DEFAULT_CURRENCY_TABLE,
  DemoSessionIdSchema,
  IdempotencyKeySchema,
  IdempotencyRecordSchema,
  ImportIdSchema,
  RuleConfigSchema,
  RunIdSchema,
  canonicalHash,
  encodeContract,
  err,
  isUtcTimestamp,
  ok,
  validate,
  type AuditRecord,
  type CurrencyTable,
  type DemoSessionId,
  type IdempotencyRecord,
  type IdempotencyScope,
  type ReconciliationRun,
  type Result,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import { ENGINE_VERSION, checkRuleConfig, createDefaultRuleConfig, reconcile } from "@fiscalbridge/reconciliation-core";
import type { AuditLogRepo, ClockPort, IdGeneratorPort, IdempotencyRepo, ImportResultRepo, RunRepo } from "../ports.js";
import { cloneData } from "./clone.js";
import { sessionActorHash } from "./session.js";

/** Most Reconciliation_Runs one Demo_Session may hold (Requirement 14.7). */
export const MAX_RUNS_PER_SESSION = 20;

/** Audit outcome code of a retried creation that returned the existing run (Requirement 15.6). */
export const RUN_CREATION_REPLAYED = "RUN_CREATION_REPLAYED";

const CREATE_RUN_SCOPE: IdempotencyScope = Object.freeze({ operation: "create_run" });

/** Ports and process configuration needed by `createRun`. */
export interface CreateRunDeps {
  readonly imports: ImportResultRepo;
  readonly runs: RunRepo;
  readonly idempotency: IdempotencyRepo;
  readonly audit: AuditLogRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  /** Currency_Table of the process; defaults to the contracts default table. */
  readonly currencyTable?: CurrencyTable;
}

export interface CreateRunOptions {
  /** Per-session run limit (Requirement 14.7). Default `MAX_RUNS_PER_SESSION`. */
  readonly maxRunsPerSession?: number;
}

/**
 * Request to create a run. Strings are untrusted and validated here. The
 * Rule_Config is the decoded contract value (bigint limits); the HTTP layer
 * decodes the JSON body with `RuleConfigSchema` first, and this use case checks
 * it again against the Currency_Table.
 */
export interface CreateRunInput {
  readonly sessionId: string;
  readonly bankImportId: string;
  readonly ledgerImportId: string;
  /** Omitted: the default Rule_Config for the process Currency_Table. */
  readonly ruleConfig?: RuleConfig;
  /** Client-supplied UUID identifying this logical creation (Requirement 15.6). */
  readonly idempotencyKey: string;
}

export interface CreateRunOutput {
  /** The stored run. For a replay this is the run as currently stored. */
  readonly run: ReconciliationRun;
  /** False when the Idempotency_Key was already processed and the existing run was returned. */
  readonly created: boolean;
}

export type CreateRunErrorCode =
  | "SESSION_ID_INVALID"
  | "IDEMPOTENCY_KEY_INVALID"
  | "IMPORT_ID_INVALID"
  | "RULE_CONFIG_INVALID"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IMPORT_NOT_FOUND"
  | "IMPORT_SOURCE_MISMATCH"
  | "ACCOUNT_SCOPE_MISMATCH"
  | "DUPLICATE_MOVEMENT_ID"
  | "MOVEMENT_INVALID"
  | "SESSION_NOT_FOUND"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

type CreateRunResult = Result<CreateRunOutput, CreateRunErrorCode>;

// ---------------------------------------------------------------- helpers

function positiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
  return value;
}

function nowUtc(clock: ClockPort): string {
  const now = clock.nowUtc();
  if (!isUtcTimestamp(now)) {
    throw new TypeError("ClockPort.nowUtc() must return an ISO 8601 UTC timestamp");
  }
  return now;
}

/** Per-request audit context: the session, and the entity IDs known so far. */
interface AuditContext {
  readonly deps: CreateRunDeps;
  readonly sessionId: DemoSessionId;
  importIds: readonly string[];
}

function auditRecord(context: AuditContext, outcomeCode: string, runId?: string): AuditRecord {
  const checked = validate(AuditRecordSchema, {
    recordId: context.deps.ids.recordId(),
    timestamp: nowUtc(context.deps.clock),
    actor: sessionActorHash(context.sessionId),
    action: "create_run",
    entityIds: runId === undefined ? [...context.importIds] : [runId, ...context.importIds],
    ...(runId === undefined ? {} : { runVersion: 0 }),
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Run audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

/** Audits a failure and returns it (or `SESSION_NOT_FOUND` when the session is gone). */
async function fail(context: AuditContext, code: CreateRunErrorCode): Promise<CreateRunResult> {
  const appended = await context.deps.audit.append(context.sessionId, auditRecord(context, code));
  return appended.ok ? err(code) : err(appended.error);
}

/** Replays a stored creation with an equal payload, or reports `IDEMPOTENCY_KEY_CONFLICT`. */
async function replay(context: AuditContext, record: IdempotencyRecord, payloadHash: string): Promise<CreateRunResult> {
  if (record.payloadHash !== payloadHash) return fail(context, "IDEMPOTENCY_KEY_CONFLICT");
  const run = await context.deps.runs.get(context.sessionId, record.outcome.runId);
  // The run and its key are stored atomically and erased only together with
  // the whole session, so a missing run means the session was erased meanwhile.
  if (run === undefined) return err("SESSION_NOT_FOUND");
  const appended = await context.deps.audit.append(
    context.sessionId,
    auditRecord(context, RUN_CREATION_REPLAYED, run.runId),
  );
  return appended.ok ? ok({ run, created: false }) : err(appended.error);
}

/** Canonical-JSON SHA-256 of the semantic request payload (the key itself excluded). */
function payloadHashOf(bankImportId: string, ledgerImportId: string, ruleConfig: RuleConfig): string {
  const encoded = encodeContract(RuleConfigSchema, ruleConfig);
  if (!encoded.ok) throw new TypeError("A checked Rule_Config must encode to its JSON form");
  const hash = canonicalHash({ bankImportId, ledgerImportId, ruleConfig: encoded.value });
  if (!hash.ok) throw new TypeError(`Run creation payload cannot be hashed: ${hash.error}`);
  return hash.value;
}

// ---------------------------------------------------------------- use case

/**
 * Creates a Reconciliation_Run (see the module documentation for the step
 * order, idempotency and audit). Returns the stored run and whether this call
 * created it.
 */
export async function createRun(
  deps: CreateRunDeps,
  input: CreateRunInput,
  options: CreateRunOptions = {},
): Promise<CreateRunResult> {
  const maxRunsPerSession = positiveSafeInteger(options.maxRunsPerSession ?? MAX_RUNS_PER_SESSION, "maxRunsPerSession");
  const table = deps.currencyTable ?? DEFAULT_CURRENCY_TABLE;

  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const context: AuditContext = { deps, sessionId: session.value, importIds: [] };
  const sessionId = session.value;

  const key = validate(IdempotencyKeySchema, input.idempotencyKey);
  if (!key.ok) return fail(context, "IDEMPOTENCY_KEY_INVALID");

  const bankImportId = validate(ImportIdSchema, input.bankImportId);
  const ledgerImportId = validate(ImportIdSchema, input.ledgerImportId);
  if (!bankImportId.ok || !ledgerImportId.ok) return fail(context, "IMPORT_ID_INVALID");
  context.importIds = [bankImportId.value, ledgerImportId.value];

  const config = checkRuleConfig(input.ruleConfig ?? createDefaultRuleConfig(table), table);
  if (!config.ok) return fail(context, "RULE_CONFIG_INVALID");
  const ruleConfig = config.value;

  const payloadHash = payloadHashOf(bankImportId.value, ledgerImportId.value, ruleConfig);
  const processed = await deps.idempotency.get(sessionId, CREATE_RUN_SCOPE, key.value);
  if (processed !== undefined) return replay(context, processed, payloadHash);

  const [bank, ledger] = await Promise.all([
    deps.imports.get(sessionId, bankImportId.value),
    deps.imports.get(sessionId, ledgerImportId.value),
  ]);
  if (bank === undefined || ledger === undefined) return fail(context, "IMPORT_NOT_FOUND");
  if (bank.importResult.profile.source !== "bank" || ledger.importResult.profile.source !== "ledger") {
    return fail(context, "IMPORT_SOURCE_MISMATCH");
  }
  if (bank.importResult.accountScopeId !== ledger.importResult.accountScopeId) {
    return fail(context, "ACCOUNT_SCOPE_MISMATCH");
  }

  if ((await deps.runs.count(sessionId)) >= maxRunsPerSession) return fail(context, "SESSION_LIMIT_EXCEEDED");

  // Immutable copies (Requirement 14.4): the run never shares objects with the
  // stored imports or the caller's Rule_Config.
  const bankImport = cloneData(bank.importResult);
  const ledgerImport = cloneData(ledger.importResult);
  const reconciled = reconcile(bankImport.movements, ledgerImport.movements, ruleConfig, { currencyTable: table });
  if (!reconciled.ok) {
    // The engine runs the same Rule_Config check that passed in step 4.
    if (reconciled.error === "RULE_CONFIG_INVALID") throw new TypeError("reconcile rejected a checked Rule_Config");
    return fail(context, reconciled.error);
  }

  const runId = validate(RunIdSchema, deps.ids.recordId());
  if (!runId.ok) throw new TypeError("IdGeneratorPort.recordId() must return a valid run ID");
  const createdAt = nowUtc(deps.clock);
  const run: ReconciliationRun = {
    contractVersion: CONTRACT_VERSION,
    runId: runId.value,
    accountScopeId: bankImport.accountScopeId,
    bankImport,
    ledgerImport,
    ruleConfig: cloneData(ruleConfig),
    engineVersion: ENGINE_VERSION,
    createdAt,
    runVersion: 0,
    result: reconciled.value,
  };
  const idempotency = validate(IdempotencyRecordSchema, {
    scope: CREATE_RUN_SCOPE,
    idempotencyKey: key.value,
    payloadHash,
    outcome: { runId: run.runId, runVersion: 0, entityIds: [run.runId] },
    recordedAt: createdAt,
  });
  if (!idempotency.ok) throw new TypeError("Run creation idempotency record is invalid");

  const created = await deps.runs.create(sessionId, {
    run,
    idempotency: idempotency.value,
    auditRecords: [auditRecord(context, "OK", run.runId)],
    maxRunsPerSession,
  });
  if (created.ok) return ok({ run, created: true });
  switch (created.error) {
    case "SESSION_NOT_FOUND":
      return err("SESSION_NOT_FOUND");
    case "IDEMPOTENCY_KEY_REUSED": {
      const winner = await deps.idempotency.get(sessionId, CREATE_RUN_SCOPE, key.value);
      return winner === undefined ? err("SESSION_NOT_FOUND") : replay(context, winner, payloadHash);
    }
    case "SESSION_LIMIT_EXCEEDED":
    case "CAPACITY_EXCEEDED":
      return fail(context, created.error);
    case "RUN_CHANGE_INVALID":
      throw new TypeError("RunRepo.create rejected a run creation built by createRun");
    case "RUN_ID_EXISTS":
      throw new TypeError("IdGeneratorPort.recordId() returned a run ID that is already stored");
  }
}
