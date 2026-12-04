import { hashParts, type AnomalyType, type MatchRuleId } from "@fiscalbridge/financial-contracts";

/*
 * Deterministic Match and Anomaly IDs (design §3.3 "Deterministic IDs",
 * Requirement 6.20).
 *
 * An ID is a SHA-256 (via `hashParts`, @noble/hashes) of a domain tag, the
 * rule ID or Anomaly_Type, and the involved Movement_IDs sorted by code unit
 * and de-duplicated. The ID therefore depends only on the set of movements,
 * never on input order. The domain tag keeps Match IDs and Anomaly IDs apart
 * even for equal inputs. The result is a readable prefix plus 64 hex
 * characters, which fits the contract identifier grammar (≤128 characters).
 */

export const MATCH_ID_PREFIX = "MCH-";
export const ANOMALY_ID_PREFIX = "ANM-";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Movement_IDs sorted by code unit with duplicates removed. */
export function sortedUniqueIds(movementIds: Iterable<string>): string[] {
  return [...new Set(movementIds)].sort(compareCodeUnits);
}

/** Anomaly ID from the Anomaly_Type and the involved Movement_IDs (any order). */
export function anomalyId(type: AnomalyType, movementIds: Iterable<string>): string {
  return ANOMALY_ID_PREFIX + hashParts(["anomaly", type, ...sortedUniqueIds(movementIds)]);
}

/** Match ID from the rule ID and the involved Movement_IDs (any order). */
export function matchId(ruleId: MatchRuleId, movementIds: Iterable<string>): string {
  return MATCH_ID_PREFIX + hashParts(["match", ruleId, ...sortedUniqueIds(movementIds)]);
}
