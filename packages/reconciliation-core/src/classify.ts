import type { Anomaly, AnomalyType, Evidence, Movement, RuleConfig } from "@fiscalbridge/financial-contracts";
import { feeMaxAmountOf } from "./config.js";
import { anomalyId } from "./ids.js";
import type { CandidateIndexes, IndexedMovement } from "./indexes.js";

/*
 * Post-rule classification (design §3.3 "Post rules"; Requirements 6.8, 6.9, 6.10).
 *
 * Only movements that belong to no Match after all rules are classified. A
 * movement with a Pending_Review Match has a Match, so it is not "unmatched"
 * here; its review happens through that Match.
 *
 *  - Possible_Bank_Fee (Req 6.8): a bank movement with a negative Signed_Amount
 *    whose absolute value is at most the Fee_Max_Amount of its currency (0 when
 *    not configured, so no fee classification for that currency) and whose
 *    normalized description contains a Fee_Keyword.
 *  - Unmatched_Bank_Movement / Unmatched_Ledger_Movement (Req 6.9): every other
 *    unmatched movement, by source.
 *
 * Description normalization uses the Normalized_Reference rule (NFKD, combining
 * marks removed, uppercase, only A–Z and 0–9 kept), the same form the
 * Fee_Keywords are stored in. A keyword matches when it is a substring of the
 * normalized description, so `Comisión bancaria` contains `COMISION` and
 * `GMF 4 x 1000` contains `4X1000`. The first matching keyword in Rule_Config
 * order is recorded in the Evidence.
 *
 * Evidence uses the fixed rule ID `CLASSIFY` (version 1) and Confidence_Level
 * Low: these anomalies propose no Match. They are single-movement outcomes, so
 * they record no Date_Difference_Days or Amount_Difference.
 */

/** Rule ID recorded in the Evidence of every classification Anomaly. */
export const CLASSIFY_RULE_ID = "CLASSIFY";
/** Version of the classification logic recorded in Evidence. */
export const CLASSIFY_RULE_VERSION = 1;

type ComparedFields = Record<string, string | boolean | null>;

/** Normalized_Reference form of a text: NFKD, marks removed, uppercase, `[A-Z0-9]` only. */
export function normalizeDescription(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** First Fee_Keyword (Rule_Config order) contained in the normalized description, if any. */
export function matchingFeeKeyword(description: string, keywords: readonly string[]): string | undefined {
  if (keywords.length === 0) return undefined;
  const normalized = normalizeDescription(description);
  if (normalized === "") return undefined;
  return keywords.find((keyword) => keyword !== "" && normalized.includes(keyword));
}

/**
 * True when an unmatched bank movement is a Possible_Bank_Fee (Req 6.8):
 * negative Signed_Amount, |amount| ≤ Fee_Max_Amount of its currency, and a
 * Fee_Keyword in the normalized description. Bigint comparison only.
 */
export function feeKeywordIfPossibleFee(movement: Movement, config: RuleConfig): string | undefined {
  const minor = movement.signedAmount.minorUnits;
  if (minor >= 0n) return undefined;
  const limit = feeMaxAmountOf(config, movement.signedAmount.currency);
  if (-minor > limit) return undefined;
  return matchingFeeKeyword(movement.description, config.feeKeywords);
}

function movementFields(entry: IndexedMovement): ComparedFields {
  const m = entry.movement;
  return {
    source: entry.side,
    date: m.date,
    "signedAmount.minorUnits": m.signedAmount.minorUnits.toString(),
    "signedAmount.currency": m.signedAmount.currency,
    "signedAmount.scale": String(m.signedAmount.scale),
    direction: m.direction,
    accountScopeId: m.accountScopeId,
    originalReference: m.originalReference,
    normalizedReference: m.normalizedReference,
  };
}

function singleAnomaly(type: AnomalyType, entry: IndexedMovement, extra: ComparedFields): Anomaly {
  const movementIds = [entry.movement.movementId];
  const evidence: Evidence = {
    ruleId: CLASSIFY_RULE_ID,
    ruleVersion: CLASSIFY_RULE_VERSION,
    movementIds: [...movementIds],
    comparedFields: { ...movementFields(entry), ...extra },
    confidenceLevel: "Low",
  };
  return { anomalyId: anomalyId(type, movementIds), type, movementIds, evidence };
}

/**
 * Possible_Bank_Fee and Unmatched_* anomalies for every movement absent from
 * `matchedMovementIds`, in Movement_ID order per side (the caller sorts the
 * merged output by Anomaly ID). Linear in the number of movements.
 */
export function classifyUnmatched(
  indexes: CandidateIndexes,
  matchedMovementIds: ReadonlySet<string>,
  config: RuleConfig,
): Anomaly[] {
  const anomalies: Anomaly[] = [];
  for (const entry of indexes.bank.movements) {
    if (matchedMovementIds.has(entry.movement.movementId)) continue;
    const keyword = feeKeywordIfPossibleFee(entry.movement, config);
    if (keyword !== undefined) {
      const limit = feeMaxAmountOf(config, entry.movement.signedAmount.currency);
      anomalies.push(
        singleAnomaly("Possible_Bank_Fee", entry, {
          description: entry.movement.description,
          normalizedDescription: normalizeDescription(entry.movement.description),
          feeKeyword: keyword,
          "feeMaxAmount.minorUnits": limit.toString(),
        }),
      );
    } else {
      anomalies.push(singleAnomaly("Unmatched_Bank_Movement", entry, {}));
    }
  }
  for (const entry of indexes.ledger.movements) {
    if (matchedMovementIds.has(entry.movement.movementId)) continue;
    anomalies.push(singleAnomaly("Unmatched_Ledger_Movement", entry, {}));
  }
  return anomalies;
}
