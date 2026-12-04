/**
 * `importMovements` use case (Requirements 5.11, 14.7, 14.9, 16.1, 16.2, 3.6;
 * design §3.6, §3.11 ADR-8; financial invariant 4).
 *
 * Steps, stopping at the first failure so identical input always yields the
 * same code:
 *
 * 1. Demo_Session ID shape → `SESSION_ID_INVALID`. Not audited: without a valid
 *    session there is no Audit_Log scope to write to.
 * 2. Source (`bank` or `ledger`) → `SOURCE_INVALID`.
 * 3. File size (more than `MAX_FILE_BYTES`) → `FILE_TOO_LARGE`, before any
 *    hashing, so an oversized upload costs no work.
 * 4. Import_Profile at the trust boundary (`checkImportProfile`, Requirement 3.6)
 *    → its error code; a profile for the other source → `PROFILE_SOURCE_MISMATCH`.
 * 5. Account_Scope_ID → `ACCOUNT_SCOPE_ID_INVALID`.
 * 6. Re-import shortcut (Requirement 5.11, financial invariant 4): the file
 *    content hash and the profile fingerprint (for this Account_Scope_ID) form
 *    the `ImportDedupeKey`. When the session already holds that import it is
 *    returned with `created: false` without parsing the file again. This is
 *    safe because `importCsv` is deterministic for equal bytes, profile
 *    semantics, Account_Scope_ID and the per-process Currency_Table.
 * 7. `importCsv` → its `FileErrorCode` (no movements are stored).
 * 8. `ImportResultRepo.insert` with the per-session import limit. The adapter
 *    re-checks the dedupe key in the same atomic step as the write, so two
 *    concurrent uploads of the same file still produce one Import_Result
 *    (the loser gets the winner's record with `created: false`). Errors:
 *    `SESSION_NOT_FOUND`, `SESSION_LIMIT_EXCEEDED` (Requirement 14.7),
 *    `CAPACITY_EXCEEDED` (Requirement 14.9); nothing is written on error.
 *    A replay never counts against the limit, because the adapter checks the
 *    dedupe key before the limit.
 *
 * ## Audit (Requirements 16.1, 16.2)
 *
 * Every outcome after step 1 appends one `import_movements` Audit_Log record
 * with only the Requirement 16.1 fields: `actor` is the Demo_Session ID hash,
 * `entityIds` holds the import ID on success (empty on failure), `outcomeCode`
 * is `OK` for a new import, `IMPORT_DEDUPLICATED` for a returned existing
 * import, or the error code. No file content, cell values, profile or session
 * ID goes into the record. The import insert and its audit record are two Port
 * calls (the ImportResultRepo has no combined write); the only way the append
 * can fail is that the session no longer exists, which this use case reports
 * as `SESSION_NOT_FOUND` regardless of the earlier outcome (an erased session
 * holds no import either). For an unknown session the import insert itself
 * reports `SESSION_NOT_FOUND` and no audit record is attempted.
 *
 * Raw file bytes are never stored: only the validated Import_Result (with
 * Original_Values per row, as Requirement 5.9 requires) and the hashes.
 *
 * A Port that violates its contract (an invalid import ID from the
 * ID_Generator_Port, a repeated import ID, an invalid audit record) is a
 * programmer error and throws, as in the session use cases.
 */
import {
  AccountScopeIdSchema,
  AuditRecordSchema,
  DemoSessionIdSchema,
  ImportIdSchema,
  MovementSourceSchema,
  err,
  isUtcTimestamp,
  ok,
  sha256Hex,
  validate,
  type AuditRecord,
  type CurrencyTable,
  type DemoSessionId,
  type ImportDedupeKey,
  type ImportId,
  type ImportProfile,
  type ImportRecord,
  type ImportResult,
  type MovementSource,
  type Result,
} from "@fiscalbridge/financial-contracts";
import {
  MAX_FILE_BYTES,
  checkImportProfile,
  importCsv,
  profileFingerprint,
  type FileErrorCode,
} from "@fiscalbridge/reconciliation-importers";
import type { AuditAppendErrorCode, AuditLogRepo, ClockPort, IdGeneratorPort, ImportResultRepo } from "../ports.js";
import { sessionActorHash } from "./session.js";

/** Most imports one Demo_Session may hold (Requirement 14.7). */
export const MAX_IMPORTS_PER_SESSION = 20;

/** Audit outcome code of a re-import that returned the existing Import_Result. */
export const IMPORT_DEDUPLICATED = "IMPORT_DEDUPLICATED";

/** Ports and process configuration needed by `importMovements`. */
export interface ImportMovementsDeps {
  readonly imports: ImportResultRepo;
  readonly audit: AuditLogRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  /** Currency_Table of the process; defaults to the contracts default table. */
  readonly currencyTable?: CurrencyTable;
}

export interface ImportMovementsOptions {
  /** Per-session import limit (Requirement 14.7). Default `MAX_IMPORTS_PER_SESSION`. */
  readonly maxImportsPerSession?: number;
}

/** Request of one import. Every field except `bytes` is untrusted and validated here. */
export interface ImportMovementsInput {
  readonly sessionId: string;
  readonly source: string;
  /** The uploaded file content, held in memory only (Requirement 17.7). */
  readonly bytes: Uint8Array;
  readonly profile: unknown;
  readonly accountScopeId: string;
}

export interface ImportMovementsOutput {
  readonly importId: ImportId;
  readonly importResult: ImportResult;
  /** False when the session already held this import and it was returned unchanged (Requirement 5.11). */
  readonly created: boolean;
}

export type ImportMovementsErrorCode =
  | FileErrorCode
  | "SESSION_ID_INVALID"
  | "SOURCE_INVALID"
  | "PROFILE_SOURCE_MISMATCH"
  | "SESSION_NOT_FOUND"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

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

function auditRecord(
  deps: ImportMovementsDeps,
  sessionId: DemoSessionId,
  outcomeCode: string,
  entityIds: readonly string[],
): AuditRecord {
  const checked = validate(AuditRecordSchema, {
    recordId: deps.ids.recordId(),
    timestamp: nowUtc(deps.clock),
    actor: sessionActorHash(sessionId),
    action: "import_movements",
    entityIds: [...entityIds],
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Import audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

/** Appends the audit record; the error code when it cannot be stored (the session is gone or the Audit_Log is full). */
async function appendAudit(
  deps: ImportMovementsDeps,
  sessionId: DemoSessionId,
  outcomeCode: string,
  entityIds: readonly string[] = [],
): Promise<AuditAppendErrorCode | undefined> {
  const appended = await deps.audit.append(sessionId, auditRecord(deps, sessionId, outcomeCode, entityIds));
  return appended.ok ? undefined : appended.error;
}

/**
 * Audits a failure and returns it. When the failure cannot be recorded (the session is gone, or the
 * session's or the process's Audit_Log is full, Requirement 16.4) the import is rejected with that
 * code instead, so the caller always sees an error when an outcome goes unrecorded.
 */
async function fail(
  deps: ImportMovementsDeps,
  sessionId: DemoSessionId,
  code: ImportMovementsErrorCode,
): Promise<Result<never, ImportMovementsErrorCode>> {
  const unrecorded = await appendAudit(deps, sessionId, code);
  return unrecorded === undefined ? err(code) : err(unrecorded);
}

/** Audits a success and returns it, or the code of the audit record that could not be stored. */
async function succeed(
  deps: ImportMovementsDeps,
  sessionId: DemoSessionId,
  record: ImportRecord,
  created: boolean,
): Promise<Result<ImportMovementsOutput, ImportMovementsErrorCode>> {
  const unrecorded = await appendAudit(deps, sessionId, created ? "OK" : IMPORT_DEDUPLICATED, [record.importId]);
  if (unrecorded !== undefined) return err(unrecorded);
  return ok({ importId: record.importId, importResult: record.importResult, created });
}

// ---------------------------------------------------------------- use case

/**
 * Imports a bank or ledger CSV into a Demo_Session (see module documentation
 * for the step order, re-import deduplication and audit). Returns the stored
 * import ID, its Import_Result and whether it was created by this call.
 */
export async function importMovements(
  deps: ImportMovementsDeps,
  input: ImportMovementsInput,
  options: ImportMovementsOptions = {},
): Promise<Result<ImportMovementsOutput, ImportMovementsErrorCode>> {
  const maxImportsPerSession = positiveSafeInteger(
    options.maxImportsPerSession ?? MAX_IMPORTS_PER_SESSION,
    "maxImportsPerSession",
  );

  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const sessionId = session.value;

  const sourceChecked = validate(MovementSourceSchema, input.source);
  if (!sourceChecked.ok) return fail(deps, sessionId, "SOURCE_INVALID");
  const source: MovementSource = sourceChecked.value;

  if (input.bytes.byteLength > MAX_FILE_BYTES) return fail(deps, sessionId, "FILE_TOO_LARGE");

  const profileChecked = checkImportProfile(input.profile);
  if (!profileChecked.ok) return fail(deps, sessionId, profileChecked.error);
  const profile: ImportProfile = profileChecked.value;
  if (profile.source !== source) return fail(deps, sessionId, "PROFILE_SOURCE_MISMATCH");

  const scope = validate(AccountScopeIdSchema, input.accountScopeId);
  if (!scope.ok) return fail(deps, sessionId, "ACCOUNT_SCOPE_ID_INVALID");
  const accountScopeId = scope.value;

  const fingerprint = profileFingerprint(profile, accountScopeId);
  const dedupeKey: ImportDedupeKey = {
    source,
    fileContentHash: sha256Hex(input.bytes),
    profileFingerprint: fingerprint,
    accountScopeId,
  };
  const existing = await deps.imports.findByDedupeKey(sessionId, dedupeKey);
  if (existing !== undefined) return succeed(deps, sessionId, existing, false);

  const imported = importCsv(
    input.bytes,
    profile,
    accountScopeId,
    deps.currencyTable === undefined ? {} : { currencyTable: deps.currencyTable },
  );
  if (!imported.ok) return fail(deps, sessionId, imported.error);

  const importId = validate(ImportIdSchema, deps.ids.recordId());
  if (!importId.ok) {
    throw new TypeError("IdGeneratorPort.recordId() must return a valid import ID");
  }
  const record: ImportRecord = {
    importId: importId.value,
    createdAt: nowUtc(deps.clock),
    profileFingerprint: fingerprint,
    importResult: imported.value,
  };

  // The success record is stored in the same atomic step as the import, so an import is never kept
  // without its record: when the Audit_Log has no room the import is refused and nothing is stored.
  const successRecord = auditRecord(deps, sessionId, "OK", [record.importId]);
  const inserted = await deps.imports.insert(sessionId, record, { maxImportsPerSession, auditRecords: [successRecord] });
  if (!inserted.ok) {
    switch (inserted.error) {
      case "SESSION_NOT_FOUND":
        return err("SESSION_NOT_FOUND");
      case "IMPORT_ID_EXISTS":
        throw new TypeError("IdGeneratorPort.recordId() returned an import ID that is already stored");
      case "SESSION_LIMIT_EXCEEDED":
      case "CAPACITY_EXCEEDED":
        return fail(deps, sessionId, inserted.error);
    }
  }
  if (inserted.value.created) {
    return ok({ importId: inserted.value.record.importId, importResult: inserted.value.record.importResult, created: true });
  }
  // Stored by a concurrent identical import between the lookup and the insert: record the deduplication.
  return succeed(deps, sessionId, inserted.value.record, false);
}
