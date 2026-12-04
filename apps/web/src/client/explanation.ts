import {
  AnomalyIdSchema,
  ExplanationSchema,
  ExplanationSourceSchema,
  FallbackReasonCodeSchema,
  validate,
  type Explanation,
  type ExplanationSource,
  type FallbackReasonCode,
} from "@fiscalbridge/financial-contracts";
import { z } from "zod";

/*
 * Answer of `POST /api/runs/:runId/explanations` as read by the explanation
 * panel (Requirements 3.6, 10.12). The body is validated with the contract
 * Explanation schema before anything is rendered; an unexpected shape is
 * treated as RESPONSE_INVALID by the caller. The explanation is read-only:
 * nothing in the browser acts on its content.
 */

const ExplanationAnswerSchema = z.object({
  runId: z.string().min(1),
  runVersion: z.int().min(0),
  anomalyId: AnomalyIdSchema,
  source: ExplanationSourceSchema,
  fallbackReason: FallbackReasonCodeSchema.optional(),
  explanation: ExplanationSchema,
});

export interface ExplanationAnswer {
  readonly runId: string;
  readonly runVersion: number;
  readonly anomalyId: string;
  readonly source: ExplanationSource;
  readonly fallbackReason?: FallbackReasonCode;
  readonly explanation: Explanation;
}

/** The validated answer, or undefined when `body` has another shape. */
export function readExplanationAnswer(body: unknown): ExplanationAnswer | undefined {
  const checked = validate(ExplanationAnswerSchema, body);
  return checked.ok ? checked.value : undefined;
}
