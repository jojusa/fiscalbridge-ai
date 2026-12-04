import {
  sub,
  type ConfidenceLevel,
  type Evidence,
  type Movement,
  type ReferenceMatchKind,
  type RuleId,
} from "@fiscalbridge/financial-contracts";
import { sortedUniqueIds } from "./ids.js";
import type { IndexedMovement } from "./indexes.js";

/*
 * Evidence of rule outcomes (Requirement 6.10, design §3.3 "Evidence").
 *
 * Pair Evidence (a Match, or the Amount_Difference Anomaly of an R4 Match)
 * records: rule ID and version, both Movement_IDs, the compared field values of
 * both movements (date, Signed_Amount as Minor_Units/currency/Scale strings,
 * Direction, Account_Scope_ID, Original_Reference, Normalized_Reference), the
 * Reference_Match_Kind when the rule compares references, Date_Difference_Days
 * (bank minus ledger) and, only when both movements have equal Currency_Code
 * and Scale, Amount_Difference (bank minus ledger).
 *
 * Ambiguous_Match Evidence records the probe movement, the recorded candidates
 * (at most Max_Candidates_Per_Movement, ordered by Movement_ID) in
 * `candidateMovementIds`, the total candidate count before truncation in
 * `candidateTotal`, and whether the list was truncated (`saturated`).
 * Amounts appear as base-10 strings, never JSON numbers.
 */

/** Version of the R1–R4 rule logic recorded in Evidence. */
export const RULE_VERSION = 1;

/** Confidence_Level per rule (Requirement 6.1). */
export const RULE_CONFIDENCE: Readonly<Record<RuleId, ConfidenceLevel>> = Object.freeze({
  R1_EXACT: "High",
  R2_REFERENCE: "Medium",
  R3_AMOUNT_DATE: "Low",
  R4_AMOUNT_DIFFERENCE: "Low",
});

/** Rules whose conditions compare Normalized_References (Reference_Match_Kind is recorded for them). */
export const RULE_COMPARES_REFERENCES: Readonly<Record<RuleId, boolean>> = Object.freeze({
  R1_EXACT: true,
  R2_REFERENCE: true,
  R3_AMOUNT_DATE: false,
  R4_AMOUNT_DIFFERENCE: true,
});

type ComparedFields = Record<string, string | boolean | null>;

/**
 * Reference_Match_Kind of two movements: Exact when the Original_References are
 * identical after trimming, Normalized when only the non-empty
 * Normalized_References are equal, `undefined` when the references differ or
 * are empty.
 */
export function referenceMatchKind(a: Movement, b: Movement): ReferenceMatchKind | undefined {
  if (a.normalizedReference === "" || a.normalizedReference !== b.normalizedReference) return undefined;
  return a.originalReference.trim() === b.originalReference.trim() ? "Exact" : "Normalized";
}

/** Compared-field names of one movement, in Evidence order. Built once per prefix, not per Evidence. */
const MOVEMENT_FIELD_NAMES = [
  "date",
  "signedAmount.minorUnits",
  "signedAmount.currency",
  "signedAmount.scale",
  "direction",
  "accountScopeId",
  "originalReference",
  "normalizedReference",
] as const;
type FieldKeys = readonly string[];
function fieldKeys(prefix: string): FieldKeys {
  return Object.freeze(MOVEMENT_FIELD_NAMES.map((name) => `${prefix}.${name}`));
}
const BANK_KEYS = fieldKeys("bank");
const LEDGER_KEYS = fieldKeys("ledger");
const PROBE_KEYS = fieldKeys("probe");

/** Writes the compared fields of m under keys (same order as MOVEMENT_FIELD_NAMES). */
function writeMovementFields(target: ComparedFields, keys: FieldKeys, m: Movement): void {
  const values = [
    m.date,
    m.signedAmount.minorUnits.toString(),
    m.signedAmount.currency,
    String(m.signedAmount.scale),
    m.direction,
    m.accountScopeId,
    m.originalReference,
    m.normalizedReference,
  ];
  for (let i = 0; i < values.length; i += 1) target[keys[i] ?? ""] = values[i] ?? "";
}

function pairFields(bank: Movement, ledger: Movement, kind: ReferenceMatchKind | undefined): ComparedFields {
  const fields: ComparedFields = {};
  writeMovementFields(fields, BANK_KEYS, bank);
  writeMovementFields(fields, LEDGER_KEYS, ledger);
  if (kind !== undefined) fields.referenceMatchKind = kind;
  return fields;
}

/** Evidence of one bank–ledger pair under `ruleId`. */
export function pairEvidence(ruleId: RuleId, bank: IndexedMovement, ledger: IndexedMovement): Evidence {
  const kind = RULE_COMPARES_REFERENCES[ruleId] ? referenceMatchKind(bank.movement, ledger.movement) : undefined;
  // `sub` refuses different currency or Scale, so Amount_Difference is present only for equal currencies.
  const difference = sub(bank.movement.signedAmount, ledger.movement.signedAmount);
  return {
    ruleId,
    ruleVersion: RULE_VERSION,
    movementIds: sortedUniqueIds([bank.movement.movementId, ledger.movement.movementId]),
    comparedFields: pairFields(bank.movement, ledger.movement, kind),
    ...(difference.ok ? { amountDifference: difference.value } : {}),
    dateDifferenceDays: bank.day - ledger.day,
    confidenceLevel: RULE_CONFIDENCE[ruleId],
  };
}

/**
 * Evidence of an Ambiguous_Match: `probe` had `total` candidates under `ruleId`,
 * of which `recorded` (already ordered by Movement_ID, at most the cap) are listed.
 */
export function ambiguityEvidence(
  ruleId: RuleId,
  probe: IndexedMovement,
  recorded: readonly IndexedMovement[],
  total: number,
): Evidence {
  const comparesReferences = RULE_COMPARES_REFERENCES[ruleId];
  const comparedFields: ComparedFields = { "probe.movementId": probe.movement.movementId, "probe.source": probe.side };
  writeMovementFields(comparedFields, PROBE_KEYS, probe.movement);
  comparedFields.saturated = total > recorded.length;
  recorded.forEach((entry, i) => {
    comparedFields[`candidates.${String(i)}.originalReference`] = entry.movement.originalReference;
    if (comparesReferences) {
      comparedFields[`candidates.${String(i)}.referenceMatchKind`] =
        referenceMatchKind(probe.movement, entry.movement) ?? null;
    }
  });
  const candidateIds = recorded.map((e) => e.movement.movementId);
  return {
    ruleId,
    ruleVersion: RULE_VERSION,
    movementIds: sortedUniqueIds([probe.movement.movementId, ...candidateIds]),
    comparedFields,
    confidenceLevel: RULE_CONFIDENCE[ruleId],
    candidateMovementIds: sortedUniqueIds(candidateIds),
    candidateTotal: total,
  };
}
