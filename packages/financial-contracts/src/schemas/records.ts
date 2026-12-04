import { z } from "zod";
import { coded, codedError } from "./issue.js";
import { ExplanationSchema } from "./explanation.js";
import { ImportResultSchema } from "./import.js";
import { MovementSourceSchema } from "./enums.js";
import {
  AccountScopeIdSchema,
  CountSchema,
  IDENTIFIER_PATTERN,
  IdempotencyKeySchema,
  RunIdSchema,
  Sha256HexSchema,
  UtcTimestampSchema,
} from "./primitives.js";

/**
 * Application storage records: the values the reconciliation-application Ports
 * read and write (Requirements 1.8, 14, 15, 16). They are not top-level
 * exchange contracts, so they carry no `contractVersion`; the contracts they
 * embed (Import_Result, Explanation) carry their own.
 */

// ---------------------------------------------------------------- identifiers

/**
 * Demo_Session ID: 22 to 128 characters of letters, digits, `_` or `-`
 * (22 base64url characters hold 132 bits, 32 hex characters 128 bits). The
 * schema checks the shape only; at least 128 random bits (Requirement 14.1)
 * is the duty of the production ID_Generator_Port.
 */
export const DemoSessionIdSchema = z
  .string(codedError("SESSION_ID_INVALID", "Demo_Session ID must be a string"))
  .regex(/^[A-Za-z0-9_-]{22,128}$/, {
    error: coded("SESSION_ID_INVALID", "Demo_Session ID must be 22-128 letters, digits, '_' or '-'"),
  });
export type DemoSessionId = z.infer<typeof DemoSessionIdSchema>;

/** Identifier of a stored record (audit record, import), from the ID_Generator_Port. */
export const RecordIdSchema = z
  .string(codedError("RECORD_ID_INVALID", "Record ID must be a string"))
  .regex(IDENTIFIER_PATTERN, { error: coded("RECORD_ID_INVALID", "Record ID must follow the identifier grammar") });
export type RecordId = z.infer<typeof RecordIdSchema>;

/** Identifier of a stored import, referenced by `GET /api/imports/:id`. */
export const ImportIdSchema = z
  .string(codedError("IMPORT_ID_INVALID", "Import ID must be a string"))
  .regex(IDENTIFIER_PATTERN, { error: coded("IMPORT_ID_INVALID", "Import ID must follow the identifier grammar") });
export type ImportId = z.infer<typeof ImportIdSchema>;

/** Stable upper-snake-case code: `OK` or an error code such as `VERSION_CONFLICT`. */
export const OutcomeCodeSchema = z
  .string(codedError("OUTCOME_CODE_INVALID", "Outcome code must be a string"))
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, { error: coded("OUTCOME_CODE_INVALID", "Outcome code must be upper snake case") });
export type OutcomeCode = z.infer<typeof OutcomeCodeSchema>;

/** At most this many entity IDs per audit record or idempotency outcome. */
export const MAX_RECORD_ENTITY_IDS = 100;

const EntityIdsSchema = z
  .array(
    z.string().regex(IDENTIFIER_PATTERN, { error: coded("ENTITY_ID_INVALID", "Entity ID must follow the identifier grammar") }),
  )
  .max(MAX_RECORD_ENTITY_IDS);

// ---------------------------------------------------------------- Demo_Session

/** A Demo_Session and its last activity, used by the Session_TTL sweeper (Requirement 14.5). */
export const SessionRecordSchema = z.strictObject({
  sessionId: DemoSessionIdSchema,
  createdAt: UtcTimestampSchema,
  lastActivityAt: UtcTimestampSchema,
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

// ---------------------------------------------------------------- Audit_Log

/** Audited operations (Requirement 16.1). */
export const AUDIT_ACTIONS = [
  "import_movements",
  "create_run",
  "approve_match",
  "reject_match",
  "reverse_match",
  "pair_movements",
  "export_run",
  "request_explanation",
  "delete_session_data",
  "expire_session",
] as const;
export const AuditActionSchema = z.enum(AUDIT_ACTIONS, codedError("AUDIT_ACTION_INVALID", `Audit action must be one of: ${AUDIT_ACTIONS.join(", ")}`));
export type AuditAction = z.infer<typeof AuditActionSchema>;

/**
 * One append-only Audit_Log record with exactly the fields of Requirement 16.1.
 * The strict shape rejects any extra field, so API keys, cookie values, raw file
 * content and prompts cannot be stored here (Requirement 16.2). `actor` is the
 * Demo_Session ID hash, never the session ID.
 */
export const AuditRecordSchema = z.strictObject({
  recordId: RecordIdSchema,
  timestamp: UtcTimestampSchema,
  actor: Sha256HexSchema,
  action: AuditActionSchema,
  entityIds: EntityIdsSchema,
  runVersion: CountSchema.optional(),
  outcomeCode: OutcomeCodeSchema,
});
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

// ---------------------------------------------------------------- imports

/**
 * A stored Import_Result. `profileFingerprint` is the importer's fingerprint of
 * the Import_Profile for the import's Account_Scope_ID; with the profile source,
 * the file content hash and the Account_Scope_ID it forms the re-import key of
 * Requirement 5.11 (see `ImportDedupeKey`).
 */
export const ImportRecordSchema = z.strictObject({
  importId: ImportIdSchema,
  createdAt: UtcTimestampSchema,
  profileFingerprint: Sha256HexSchema,
  importResult: ImportResultSchema,
});
export type ImportRecord = z.infer<typeof ImportRecordSchema>;

/** Same source, file content, profile and Account_Scope_ID: one Import_Result per Demo_Session (Requirement 5.11). */
export const ImportDedupeKeySchema = z.strictObject({
  source: MovementSourceSchema,
  fileContentHash: Sha256HexSchema,
  profileFingerprint: Sha256HexSchema,
  accountScopeId: AccountScopeIdSchema,
});
export type ImportDedupeKey = z.infer<typeof ImportDedupeKeySchema>;

// ---------------------------------------------------------------- idempotency

/**
 * Where an Idempotency_Key is unique: Reconciliation_Run creation is scoped to
 * the Demo_Session (Requirement 15.6); Manual_Decisions to one run (Requirement 9.2).
 */
export const IdempotencyScopeSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("create_run") }),
  z.strictObject({ operation: z.literal("manual_decision"), runId: RunIdSchema }),
]);
export type IdempotencyScope = z.infer<typeof IdempotencyScopeSchema>;

/** Successful outcome replayed for a retried request: the run and the Run_Version it produced. */
export const IdempotencyOutcomeSchema = z.strictObject({
  runId: RunIdSchema,
  runVersion: CountSchema,
  entityIds: EntityIdsSchema,
});
export type IdempotencyOutcome = z.infer<typeof IdempotencyOutcomeSchema>;

/**
 * A processed Idempotency_Key. `payloadHash` is the canonical-JSON SHA-256 of
 * the request payload: an equal hash replays `outcome`, a different hash is
 * `IDEMPOTENCY_KEY_CONFLICT` (Requirements 9.2, 9.5, 15.6).
 */
export const IdempotencyRecordSchema = z.strictObject({
  scope: IdempotencyScopeSchema,
  idempotencyKey: IdempotencyKeySchema,
  payloadHash: Sha256HexSchema,
  outcome: IdempotencyOutcomeSchema,
  recordedAt: UtcTimestampSchema,
});
export type IdempotencyRecord = z.infer<typeof IdempotencyRecordSchema>;

// ---------------------------------------------------------------- explanations

/**
 * Cache key of an Explanation within one Demo_Session (Requirement 10.10). The
 * Demo_Session ID is passed separately to every Port call, so no entry is shared
 * across sessions.
 */
export const ExplanationCacheKeySchema = z.strictObject({
  evidenceHash: Sha256HexSchema,
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  promptVersion: z.string().min(1).max(32),
});
export type ExplanationCacheKey = z.infer<typeof ExplanationCacheKeySchema>;

/** A cached Explanation with its key. */
export const ExplanationRecordSchema = z.strictObject({
  key: ExplanationCacheKeySchema,
  explanation: ExplanationSchema,
  createdAt: UtcTimestampSchema,
});
export type ExplanationRecord = z.infer<typeof ExplanationRecordSchema>;
