import { z } from "zod";
import {
  AnomalyTypeSchema,
  ExplanationSourceSchema,
  FallbackReasonCodeSchema,
  ReviewActionSchema,
  UncertaintySchema,
} from "./enums.js";
import { ContractVersionSchema, CurrencyCodeSchema, FIELD_KEY_PATTERN, MovementIdSchema } from "./primitives.js";
import { versioned } from "./versioned.js";

/**
 * A verified fact: a claim about one field of a cited movement, or of the
 * Evidence when `movementId` is absent. `currency` accompanies amount values.
 */
export const VerifiedFactSchema = z.strictObject({
  movementId: MovementIdSchema.optional(),
  field: z.string().regex(FIELD_KEY_PATTERN),
  value: z.string().max(500),
  currency: CurrencyCodeSchema.optional(),
});
export type VerifiedFact = z.infer<typeof VerifiedFactSchema>;

/** A hypothesis, explicitly labelled as such (Requirement 10.5). */
export const HypothesisSchema = z.strictObject({
  label: z.literal("hypothesis"),
  text: z.string().min(1).max(1000),
});
export type Hypothesis = z.infer<typeof HypothesisSchema>;

/**
 * Structured explanation of one Anomaly (Requirement 10.5). Bounded sizes keep
 * model responses small. Relational checks against the Reconciliation_Result
 * (citations, evidence, amounts) belong to the anomaly-analysis validator.
 */
export const ExplanationSchema = versioned(
  z.strictObject({
    contractVersion: ContractVersionSchema,
    anomalyType: AnomalyTypeSchema,
    ruleId: z.string().min(1).max(64).optional(),
    source: ExplanationSourceSchema,
    summary: z.string().min(1).max(2000),
    verifiedFacts: z.array(VerifiedFactSchema).max(50),
    hypotheses: z.array(HypothesisSchema).max(10),
    recommendations: z.array(ReviewActionSchema).max(8),
    uncertainty: UncertaintySchema,
    citedMovementIds: z.array(MovementIdSchema).max(200),
    fallbackReason: FallbackReasonCodeSchema.optional(),
  }),
);
export type Explanation = z.infer<typeof ExplanationSchema>;
