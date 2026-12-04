import { z } from "zod";
import { coded } from "./issue.js";
import { ImportResultSchema } from "./import.js";
import { ManualDecisionKindSchema } from "./enums.js";
import {
  AccountScopeIdSchema,
  ContractVersionSchema,
  CountSchema,
  IdempotencyKeySchema,
  MatchIdSchema,
  MovementIdSchema,
  PositiveIntSchema,
  RunIdSchema,
  Sha256HexSchema,
  UtcTimestampSchema,
} from "./primitives.js";
import { ReconciliationResultSchema } from "./reconciliation.js";
import { RuleConfigSchema } from "./rule-config.js";
import { versioned } from "./versioned.js";

/**
 * One reconciliation execution bound to immutable copies of its two
 * Import_Results (Requirement 14.4). Enforces bank/ledger sources
 * (`IMPORT_SOURCE_MISMATCH`) and one Account_Scope_ID (`ACCOUNT_SCOPE_MISMATCH`).
 */
export const ReconciliationRunSchema = versioned(
  z
    .strictObject({
      contractVersion: ContractVersionSchema,
      runId: RunIdSchema,
      accountScopeId: AccountScopeIdSchema,
      bankImport: ImportResultSchema,
      ledgerImport: ImportResultSchema,
      ruleConfig: RuleConfigSchema,
      engineVersion: PositiveIntSchema,
      createdAt: UtcTimestampSchema,
      runVersion: CountSchema,
      result: ReconciliationResultSchema,
    })
    .superRefine((run, ctx) => {
      const sides = [
        ["bankImport", run.bankImport, "bank"],
        ["ledgerImport", run.ledgerImport, "ledger"],
      ] as const;
      for (const [key, importResult, source] of sides) {
        if (importResult.profile.source !== source) {
          ctx.addIssue({
            code: "custom",
            path: [key, "profile", "source"],
            message: coded("IMPORT_SOURCE_MISMATCH", `${key} must come from a ${source} import`),
          });
        }
        if (importResult.accountScopeId !== run.accountScopeId) {
          ctx.addIssue({
            code: "custom",
            path: [key, "accountScopeId"],
            message: coded("ACCOUNT_SCOPE_MISMATCH", "Both imports must share the run's Account_Scope_ID"),
          });
        }
      }
    }),
);
export type ReconciliationRun = z.infer<typeof ReconciliationRunSchema>;

export const MAX_REASON_LENGTH = 500;

/** Reason text: 1 to 500 characters (code points), not blank after trimming (`REASON_INVALID`, Requirement 9.8). */
export const ReasonSchema = z.string().refine(
  // Array.from counts Unicode code points, so one emoji or accented letter is one character.
  (text) => text.trim().length > 0 && Array.from(text).length <= MAX_REASON_LENGTH,
  { error: coded("REASON_INVALID", `Reason must be 1 to ${String(MAX_REASON_LENGTH)} characters and not blank`) },
);

/**
 * A user decision on one Match (approve, reject, reverse) or, in P1, on two
 * movements (pair). `actor` is the Demo_Session ID hash. Kinds approve, reject
 * and reverse need `matchId` and no `movementIds`; `pair` needs two
 * `movementIds` and no `matchId` (`DECISION_TARGET_INVALID`).
 */
export const ManualDecisionSchema = versioned(
  z
    .strictObject({
      contractVersion: ContractVersionSchema,
      kind: ManualDecisionKindSchema,
      matchId: MatchIdSchema.optional(),
      movementIds: z.array(MovementIdSchema).optional(),
      reason: ReasonSchema,
      actor: Sha256HexSchema,
      timestamp: UtcTimestampSchema,
      expectedRunVersion: CountSchema,
      idempotencyKey: IdempotencyKeySchema,
    })
    .superRefine((decision, ctx) => {
      const valid =
        decision.kind === "pair"
          ? decision.matchId === undefined && decision.movementIds?.length === 2
          : decision.matchId !== undefined && decision.movementIds === undefined;
      if (!valid) {
        ctx.addIssue({
          code: "custom",
          path: decision.kind === "pair" ? ["movementIds"] : ["matchId"],
          message: coded(
            "DECISION_TARGET_INVALID",
            decision.kind === "pair" ? "A pair decision needs exactly two movementIds and no matchId" : "This decision needs a matchId and no movementIds",
          ),
        });
      }
    }),
);
export type ManualDecision = z.infer<typeof ManualDecisionSchema>;

/**
 * JSON export of a Reconciliation_Run (Requirement 13.2): the run as stored,
 * whose Reconciliation_Result already has every Manual_Decision applied, and
 * those Manual_Decisions in recorded order. Minor_Units travel as base-10
 * strings through the nested Money codecs.
 */
export const RunExportSchema = versioned(
  z.strictObject({
    contractVersion: ContractVersionSchema,
    run: ReconciliationRunSchema,
    manualDecisions: z.array(ManualDecisionSchema),
  }),
);
export type RunExport = z.infer<typeof RunExportSchema>;
