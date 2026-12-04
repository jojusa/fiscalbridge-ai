import { z } from "zod";
import { coded } from "./issue.js";
import { RuleIdSchema } from "./enums.js";
import { ContractVersionSchema, CurrencyCodeSchema, NonNegativeMinorUnitsCodec, PositiveIntSchema } from "./primitives.js";
import { versioned } from "./versioned.js";

function ranged(min: number, max: number, label: string) {
  const text = `${label} must be an integer from ${String(min)} to ${String(max)}`;
  return z
    .int({ error: (issue) => (issue.input === undefined ? undefined : coded("VALUE_OUT_OF_RANGE", text)) })
    .min(min, { error: coded("VALUE_OUT_OF_RANGE", text) })
    .max(max, { error: coded("VALUE_OUT_OF_RANGE", text) });
}

/** Fee keyword in Normalized_Reference form (A-Z, 0-9), for example `COMISION` or `4X1000`. */
const feeKeyword = z
  .string()
  .regex(/^[A-Z0-9]{1,40}$/, { error: coded("FEE_KEYWORD_INVALID", "Fee keywords must be 1-40 characters of A-Z and 0-9") });

/**
 * Versioned reconciliation policy (Glossary: Rule_Config). Per-currency limits
 * are Minor_Units (base-10 strings in JSON, bigint in memory). Ranges follow
 * Requirement 6.13; whether each currency exists in the Currency_Table is
 * checked by the engine, which maps any failure to `RULE_CONFIG_INVALID`.
 */
export const RuleConfigSchema = versioned(
  z
    .strictObject({
      contractVersion: ContractVersionSchema,
      version: PositiveIntSchema,
      enabledRules: z.array(RuleIdSchema).max(4),
      dateToleranceDays: ranged(0, 31, "Date_Tolerance_Days"),
      amountDifferenceLimit: z.record(CurrencyCodeSchema, NonNegativeMinorUnitsCodec),
      amountDifferenceLimitBps: z.record(CurrencyCodeSchema, ranged(0, 10_000, "Amount_Difference_Limit_Bps")).optional(),
      r3AutoAccept: z.boolean(),
      maxCandidatesPerMovement: ranged(2, 100, "Max_Candidates_Per_Movement"),
      feeKeywords: z.array(feeKeyword).max(50),
      feeMaxAmount: z.record(CurrencyCodeSchema, NonNegativeMinorUnitsCodec),
      groupMatching: z.boolean(),
    })
    .superRefine((config, ctx) => {
      if (new Set(config.enabledRules).size !== config.enabledRules.length) {
        ctx.addIssue({
          code: "custom",
          path: ["enabledRules"],
          message: coded("RULE_ID_DUPLICATE", "Each rule may be enabled once"),
        });
      }
    }),
);
export type RuleConfig = z.infer<typeof RuleConfigSchema>;
