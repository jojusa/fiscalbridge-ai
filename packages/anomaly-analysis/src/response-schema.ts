import { ANOMALY_TYPES, REVIEW_ACTIONS, UNCERTAINTY_LEVELS } from "@fiscalbridge/financial-contracts";
import { EVIDENCE_FACT_FIELDS, MOVEMENT_FACT_FIELDS } from "./evidence-reader.js";

/*
 * JSON schema of the model response for PROMPT_VERSION `explain-v1` (design §7).
 *
 * A provider that supports strict Structured Outputs can be told this schema, so the model cannot
 * return a field outside the contract or an enum value the Explanation validator would reject. It
 * describes `ExplanationResponseBody`: the fields the model returns, without `contractVersion`,
 * `source` or `fallbackReason`, which the AI_Explainer sets.
 *
 * It is a request aid, never a guarantee. Every response still goes through `validateExplanation`
 * (schema, citations, Review_Actions, evidence, amounts) and falls back to the deterministic
 * Explanation when it fails. Size limits (`maxItems`, `maxLength`), citation and amount checks are
 * therefore not repeated here: they would only add keywords a provider may refuse.
 *
 * Strict-mode shape: the root is an object; every object lists all its properties as `required` and
 * sets `additionalProperties: false`; the contract's optional fields (`ruleId`, a fact's `movementId`
 * and `currency`) are required here and nullable. A null means "absent": the provider adapter drops
 * null properties before the validator reads the text. Only `type`, `properties`, `required`,
 * `additionalProperties`, `items` and `enum` are used.
 */

/** Name the provider gets for the schema. */
export const EXPLANATION_RESPONSE_SCHEMA_NAME = "fiscalbridge_explanation";

type JsonSchema = { readonly [key: string]: unknown };

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const NULLABLE_STRING = { type: ["string", "null"] } as const;

const FACT_FIELDS: readonly string[] = [...new Set<string>([...MOVEMENT_FACT_FIELDS, ...EVIDENCE_FACT_FIELDS])];

export const EXPLANATION_RESPONSE_JSON_SCHEMA: JsonSchema = deepFreeze({
  type: "object",
  additionalProperties: false,
  required: ["anomalyType", "ruleId", "summary", "verifiedFacts", "hypotheses", "recommendations", "uncertainty", "citedMovementIds"],
  properties: {
    anomalyType: { type: "string", enum: [...ANOMALY_TYPES] },
    ruleId: NULLABLE_STRING,
    summary: { type: "string" },
    verifiedFacts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["movementId", "field", "value", "currency"],
        properties: {
          movementId: NULLABLE_STRING,
          field: { type: "string", enum: FACT_FIELDS },
          value: { type: "string" },
          currency: NULLABLE_STRING,
        },
      },
    },
    hypotheses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "text"],
        properties: {
          label: { type: "string", enum: ["hypothesis"] },
          text: { type: "string" },
        },
      },
    },
    recommendations: { type: "array", items: { type: "string", enum: [...REVIEW_ACTIONS] } },
    uncertainty: { type: "string", enum: [...UNCERTAINTY_LEVELS] },
    citedMovementIds: { type: "array", items: { type: "string" } },
  },
});
