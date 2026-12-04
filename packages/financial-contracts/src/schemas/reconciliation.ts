import { z } from "zod";
import { coded } from "./issue.js";
import {
  AnomalyTypeSchema,
  ConfidenceLevelSchema,
  MatchRuleIdSchema,
  MatchStatusSchema,
  MovementStatusSchema,
} from "./enums.js";
import {
  AnomalyIdSchema,
  ContractVersionSchema,
  CountSchema,
  CurrencyCodeSchema,
  FIELD_KEY_PATTERN,
  MatchIdSchema,
  MoneyCodec,
  MovementIdSchema,
  PositiveIntSchema,
} from "./primitives.js";
import { versioned } from "./versioned.js";

const fieldKey = z.string().regex(FIELD_KEY_PATTERN, {
  error: coded("FIELD_KEY_INVALID", "Field keys start with a letter and contain only letters, digits, '_' or '.'"),
});

/**
 * Compared field values recorded in Evidence, for example `bank.originalReference`,
 * `ledger.normalizedReference` or `referenceMatchKind`. Values are strings,
 * booleans or null; amounts appear as decimal strings, never JSON numbers.
 */
export const ComparedFieldsSchema = z.record(fieldKey, z.union([z.string(), z.boolean(), z.null()]));

/**
 * Structured Evidence of a Match or Anomaly (Requirement 6.10). For an
 * Ambiguous_Match, `candidateMovementIds` holds the recorded candidates (at most
 * Max_Candidates_Per_Movement, ordered by Movement_ID) and `candidateTotal` the
 * total candidate count before truncation (Requirement 6.19).
 */
export const EvidenceSchema = z
  .strictObject({
    ruleId: z.string().min(1).max(64),
    ruleVersion: PositiveIntSchema,
    movementIds: z.array(MovementIdSchema).min(1),
    comparedFields: ComparedFieldsSchema,
    amountDifference: MoneyCodec.optional(),
    dateDifferenceDays: z.int().optional(),
    confidenceLevel: ConfidenceLevelSchema,
    candidateMovementIds: z.array(MovementIdSchema).optional(),
    candidateTotal: CountSchema.optional(),
  })
  .superRefine((evidence, ctx) => {
    const recorded = evidence.candidateMovementIds?.length ?? 0;
    if (evidence.candidateTotal !== undefined && evidence.candidateTotal < recorded) {
      ctx.addIssue({
        code: "custom",
        path: ["candidateTotal"],
        message: coded("CANDIDATE_TOTAL_INVALID", "candidateTotal must be at least the number of recorded candidates"),
      });
    }
  });
export type Evidence = z.infer<typeof EvidenceSchema>;

/** A link between exactly one bank movement and one ledger movement. */
export const MatchSchema = z.strictObject({
  matchId: MatchIdSchema,
  ruleId: MatchRuleIdSchema,
  bankMovementId: MovementIdSchema,
  ledgerMovementId: MovementIdSchema,
  evidence: EvidenceSchema,
  confidenceLevel: ConfidenceLevelSchema,
  status: MatchStatusSchema,
  supersededBy: MatchIdSchema.optional(),
});
export type Match = z.infer<typeof MatchSchema>;

export const AnomalySchema = z.strictObject({
  anomalyId: AnomalyIdSchema,
  type: AnomalyTypeSchema,
  movementIds: z.array(MovementIdSchema).min(1),
  evidence: EvidenceSchema,
});
export type Anomaly = z.infer<typeof AnomalySchema>;

/** Count and total of absolute Signed_Amounts of the movements with one Movement_Status. */
export const StatusTotalSchema = z.strictObject({
  count: CountSchema,
  total: MoneyCodec,
});
export type StatusTotal = z.infer<typeof StatusTotalSchema>;

/** One entry per Movement_Status. */
export const StatusTotalsSchema = z.record(MovementStatusSchema, StatusTotalSchema);
export type StatusTotals = z.infer<typeof StatusTotalsSchema>;

/** One count per Anomaly_Type. */
export const AnomalyCountsSchema = z.record(AnomalyTypeSchema, CountSchema);
export type AnomalyCounts = z.infer<typeof AnomalyCountsSchema>;

/**
 * Reconciliation rate as a display string with one decimal place (`"66.7"`),
 * computed with integer arithmetic, or `"N/A"` when the currency has no bank
 * movements (Requirement 11.3). Never a floating-point number.
 */
export const ReconciliationRateSchema = z.union([
  z.literal("N/A"),
  z.string().regex(/^(?:100\.0|[1-9]?\d\.\d)$/, { error: coded("RATE_INVALID", "Rate must be a percentage with one decimal place") }),
]);
export type ReconciliationRate = z.infer<typeof ReconciliationRateSchema>;

/** Per-currency summary totals (Requirements 7.8, 11.2, 11.3). Amounts are absolute values. */
export const CurrencySummarySchema = z.strictObject({
  bankCount: CountSchema,
  bankTotal: MoneyCodec,
  ledgerCount: CountSchema,
  ledgerTotal: MoneyCodec,
  reconciledAmount: MoneyCodec,
  pendingAmount: MoneyCodec,
  reconciliationRate: ReconciliationRateSchema,
  anomalyCounts: AnomalyCountsSchema,
  bankByStatus: StatusTotalsSchema,
  ledgerByStatus: StatusTotalsSchema,
});
export type CurrencySummary = z.infer<typeof CurrencySummarySchema>;

/** Engine output (Glossary: Reconciliation_Result). */
export const ReconciliationResultSchema = versioned(
  z.strictObject({
    contractVersion: ContractVersionSchema,
    engineVersion: PositiveIntSchema,
    ruleConfigVersion: PositiveIntSchema,
    matches: z.array(MatchSchema),
    anomalies: z.array(AnomalySchema),
    movementStatus: z.record(MovementIdSchema, MovementStatusSchema),
    summaryByCurrency: z.record(CurrencyCodeSchema, CurrencySummarySchema),
  }),
);
export type ReconciliationResult = z.infer<typeof ReconciliationResultSchema>;
