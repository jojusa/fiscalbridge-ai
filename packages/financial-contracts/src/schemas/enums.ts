import { z } from "zod";
import { codedError } from "./issue.js";

function enumOf<const T extends readonly [string, ...string[]]>(values: T, code: string, label: string) {
  return z.enum(values, codedError(code, `${label} must be one of: ${values.join(", ")}`));
}

/** Source of a movement. */
export const MOVEMENT_SOURCES = ["bank", "ledger"] as const;
export const MovementSourceSchema = enumOf(MOVEMENT_SOURCES, "SOURCE_INVALID", "Source");
export type MovementSource = z.infer<typeof MovementSourceSchema>;

/** Direction from the reconciled bank account perspective. */
export const DIRECTIONS = ["Inflow", "Outflow"] as const;
export const DirectionSchema = enumOf(DIRECTIONS, "DIRECTION_INVALID", "Direction");
export type Direction = z.infer<typeof DirectionSchema>;

export const REFERENCE_MATCH_KINDS = ["Exact", "Normalized"] as const;
export const ReferenceMatchKindSchema = enumOf(REFERENCE_MATCH_KINDS, "REFERENCE_MATCH_KIND_INVALID", "Reference_Match_Kind");
export type ReferenceMatchKind = z.infer<typeof ReferenceMatchKindSchema>;

// The four status enumerations are deliberately separate (Requirement 8.1).

export const ROW_STATUSES = ["Valid", "Validation_Error"] as const;
export const RowStatusSchema = enumOf(ROW_STATUSES, "ROW_STATUS_INVALID", "Row_Status");
export type RowStatus = z.infer<typeof RowStatusSchema>;

export const MATCH_STATUSES = [
  "Auto_Reconciled",
  "Pending_Review",
  "Manually_Reconciled",
  "Rejected",
  "Superseded",
  "Reversed",
] as const;
export const MatchStatusSchema = enumOf(MATCH_STATUSES, "MATCH_STATUS_INVALID", "Match_Status");
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

export const MOVEMENT_STATUSES = ["Auto_Reconciled", "Manually_Reconciled", "Pending_Review", "Unmatched"] as const;
export const MovementStatusSchema = enumOf(MOVEMENT_STATUSES, "MOVEMENT_STATUS_INVALID", "Movement_Status");
export type MovementStatus = z.infer<typeof MovementStatusSchema>;

export const ANOMALY_TYPES = [
  "Amount_Difference",
  "Ambiguous_Match",
  "Potential_Duplicate",
  "Reference_Collision",
  "Currency_Mismatch",
  "Possible_Bank_Fee",
  "Unmatched_Bank_Movement",
  "Unmatched_Ledger_Movement",
] as const;
export const AnomalyTypeSchema = enumOf(ANOMALY_TYPES, "ANOMALY_TYPE_INVALID", "Anomaly_Type");
export type AnomalyType = z.infer<typeof AnomalyTypeSchema>;

export const CONFIDENCE_LEVELS = ["High", "Medium", "Low"] as const;
export const ConfidenceLevelSchema = enumOf(CONFIDENCE_LEVELS, "CONFIDENCE_LEVEL_INVALID", "Confidence_Level");
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;

/** Uncertainty of an Explanation. */
export const UNCERTAINTY_LEVELS = ["Low", "Medium", "High"] as const;
export const UncertaintySchema = enumOf(UNCERTAINTY_LEVELS, "UNCERTAINTY_INVALID", "Uncertainty");
export type Uncertainty = z.infer<typeof UncertaintySchema>;

/** One-to-one engine rules in priority order (Requirement 6.1). */
export const RULE_IDS = ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"] as const;
export const RuleIdSchema = enumOf(RULE_IDS, "RULE_ID_INVALID", "Rule ID");
export type RuleId = z.infer<typeof RuleIdSchema>;

/** Rule ID of a Match: an engine rule, or `MANUAL` for a manual pairing (P1, Requirement 21.2). */
export const MATCH_RULE_IDS = [...RULE_IDS, "MANUAL"] as const;
export const MatchRuleIdSchema = enumOf(MATCH_RULE_IDS, "RULE_ID_INVALID", "Match rule ID");
export type MatchRuleId = z.infer<typeof MatchRuleIdSchema>;

export const AMOUNT_LAYOUTS = ["Signed_Column", "Debit_Credit_Columns", "Absolute_With_Type"] as const;
export const AmountLayoutSchema = enumOf(AMOUNT_LAYOUTS, "AMOUNT_LAYOUT_INVALID", "Amount_Layout");
export type AmountLayout = z.infer<typeof AmountLayoutSchema>;

/** Zero-amount import policy (financial invariant 6). `reject` is the default. */
export const ZERO_AMOUNT_POLICIES = ["reject", "accept-for-review"] as const;
export const ZeroAmountPolicySchema = enumOf(ZERO_AMOUNT_POLICIES, "ZERO_AMOUNT_POLICY_INVALID", "Zero-amount policy");
export type ZeroAmountPolicy = z.infer<typeof ZeroAmountPolicySchema>;

/** Row_Error codes in the precedence order of Requirement 5.7 / 5.21. */
export const ROW_ERROR_CODES = [
  "COLUMN_COUNT_MISMATCH",
  "REQUIRED_VALUE_MISSING",
  "DATE_INVALID",
  "AMOUNT_FORMAT_INVALID",
  "AMOUNT_OUT_OF_RANGE",
  "PRECISION_EXCEEDS_SCALE",
  "AMOUNT_ZERO",
  "DEBIT_CREDIT_BOTH_FILLED",
  "DEBIT_CREDIT_BOTH_EMPTY",
  "NEGATIVE_IN_ABSOLUTE_COLUMN",
  "UNKNOWN_MOVEMENT_TYPE",
  "CURRENCY_UNSUPPORTED",
  "DUPLICATE_EXTERNAL_ID",
] as const;
export const RowErrorCodeSchema = enumOf(ROW_ERROR_CODES, "ROW_ERROR_CODE_INVALID", "Row_Error code");
export type RowErrorCode = z.infer<typeof RowErrorCodeSchema>;

export const IMPORT_WARNING_CODES = ["DUPLICATE_ROW"] as const;
export const ImportWarningCodeSchema = enumOf(IMPORT_WARNING_CODES, "IMPORT_WARNING_CODE_INVALID", "Import warning code");
export type ImportWarningCode = z.infer<typeof ImportWarningCodeSchema>;

/** Review flags on an accepted movement that must never be Auto_Reconciled. */
export const MOVEMENT_REVIEW_FLAGS = ["AMOUNT_ZERO"] as const;
export const MovementReviewFlagSchema = enumOf(MOVEMENT_REVIEW_FLAGS, "REVIEW_FLAG_INVALID", "Movement review flag");
export type MovementReviewFlag = z.infer<typeof MovementReviewFlagSchema>;

/** `pair` is the P1 manual pairing (Requirement 21.2); the interface exists in P0 only. */
export const MANUAL_DECISION_KINDS = ["approve", "reject", "reverse", "pair"] as const;
export const ManualDecisionKindSchema = enumOf(MANUAL_DECISION_KINDS, "DECISION_KIND_INVALID", "Manual_Decision kind");
export type ManualDecisionKind = z.infer<typeof ManualDecisionKindSchema>;

export const EXPLANATION_SOURCES = ["AI", "Simulated_AI", "Deterministic"] as const;
export const ExplanationSourceSchema = enumOf(EXPLANATION_SOURCES, "EXPLANATION_SOURCE_INVALID", "Explanation_Source");
export type ExplanationSource = z.infer<typeof ExplanationSourceSchema>;

export const FALLBACK_REASON_CODES = [
  "SCHEMA_INVALID",
  "CITATION_INVALID",
  "REVIEW_ACTION_INVALID",
  "EVIDENCE_MISMATCH",
  "UNSUPPORTED_AMOUNT",
  "PROVIDER_ERROR",
  "PROVIDER_TIMEOUT",
  "AI_QUOTA_EXCEEDED",
  "AI_GLOBAL_LIMIT_REACHED",
  /** Real AI is limited to the committed synthetic demo data; the run holds other data. */
  "AI_DATA_NOT_AUTHORIZED",
  /** The prompt is above the input-token budget; no provider call was made. */
  "AI_INPUT_TOO_LARGE",
] as const;
export const FallbackReasonCodeSchema = enumOf(FALLBACK_REASON_CODES, "FALLBACK_REASON_INVALID", "Fallback_Reason_Code");
export type FallbackReasonCode = z.infer<typeof FallbackReasonCodeSchema>;

export const REVIEW_ACTIONS = [
  "verify_amounts",
  "check_missing_ledger_entry",
  "check_missing_bank_movement",
  "check_duplicate_posting",
  "choose_correct_candidate",
  "record_bank_fee_manually",
  "confirm_currency",
  "contact_bank",
] as const;
export const ReviewActionSchema = enumOf(REVIEW_ACTIONS, "REVIEW_ACTION_INVALID", "Review_Action");
export type ReviewAction = z.infer<typeof ReviewActionSchema>;
