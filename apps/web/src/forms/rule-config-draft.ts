import { RuleIdSchema } from "@fiscalbridge/financial-contracts";
import { z } from "zod";

/*
 * Rule_Config draft of the configuration screen (Requirement 11.8), shared by
 * the client form and the server conversion (`server/api/rule-config-draft.ts`).
 *
 * The form holds every value as the text the user typed. Amount limits are
 * decimal strings in major units (`5000.00`); the server converts them to
 * bigint Minor_Units with the Scale of the process Currency_Table, so the
 * browser never turns an amount into a number (Requirement 4.9). Field names
 * and per-currency keys match the Rule_Config contract, so an issue path such
 * as `amountDifferenceLimit.COP` names the same form field on both sides.
 *
 * Blank per-currency values mean "not configured": the currency uses 0 for
 * Amount_Difference_Limit and Fee_Max_Amount (no R4 proposals, no
 * Possible_Bank_Fee) and has no basis-point limit. Group matching is P1 and is
 * always false.
 */

const MAX_FIELD_TEXT = 64;
const MAX_CURRENCY_KEYS = 50;

const fieldText = z.string().max(MAX_FIELD_TEXT);
const currencyRecord = z
  .record(z.string().regex(/^[A-Z]{3}$/), fieldText)
  .refine((record) => Object.keys(record).length <= MAX_CURRENCY_KEYS, { error: "TOO_MANY_CURRENCIES: at most 50 currencies" });

export const RuleConfigDraftSchema = z.strictObject({
  version: fieldText,
  enabledRules: z.array(RuleIdSchema).max(4),
  dateToleranceDays: fieldText,
  r3AutoAccept: z.boolean(),
  maxCandidatesPerMovement: fieldText,
  /** Fee_Keywords separated by commas or line breaks. */
  feeKeywords: z.string().max(4000),
  amountDifferenceLimit: currencyRecord,
  amountDifferenceLimitBps: currencyRecord,
  feeMaxAmount: currencyRecord,
});
export type RuleConfigDraft = z.infer<typeof RuleConfigDraftSchema>;

/** Per-currency fields of the draft. */
export const CURRENCY_DRAFT_FIELDS = ["amountDifferenceLimit", "amountDifferenceLimitBps", "feeMaxAmount"] as const;
export type CurrencyDraftField = (typeof CURRENCY_DRAFT_FIELDS)[number];
