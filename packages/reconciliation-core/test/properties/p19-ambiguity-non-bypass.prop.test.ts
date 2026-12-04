/**
 * Feature: fiscalbridge-ai, Property 19: Ambiguity non-bypass
 *
 * For all generated inputs, no movement that belongs to an Ambiguous_Match
 * Anomaly belongs to a Match from a lower-priority rule.
 *
 * **Validates: Requirements 7.11, 6.2**
 *
 * What "belongs to an Ambiguous_Match Anomaly" means (src/rules.ts, README
 * "Rule precedence and eligibility" and "Ambiguity and the candidate cap"):
 * the probe movement and its recorded candidates, i.e. the anomaly's
 * `movementIds` (equal to the probe plus `candidateMovementIds`). Each of them
 * gets a Pending_Review Match under the anomaly's rule and is therefore
 * excluded from every lower-priority rule. Unrecorded candidates of a saturated
 * movement are not covered by the anomaly: they stay eligible for lower rules
 * but can never be Auto_Reconciled (checked by Property 11), so this property
 * does not constrain them.
 *
 * Checked per Ambiguous_Match Anomaly with rule r:
 *  1. no Match with a rule of lower priority than r involves any movement of
 *     the anomaly (probe or recorded candidate);
 *  2. every Match involving the probe under r is Pending_Review and is a pair
 *     recorded by some Ambiguous_Match of r: either one of the probe's own
 *     recorded candidates, or a movement whose ambiguity recorded the probe
 *     (no reciprocal-unique pair can bypass the ambiguity inside r either).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Anomaly, Match, ReconciliationResult, RuleId } from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

/** Rule priority (Requirement 6.1): lower number means higher priority. */
const PRIORITY: Readonly<Record<RuleId, number>> = Object.freeze({
  R1_EXACT: 1,
  R2_REFERENCE: 2,
  R3_AMOUNT_DATE: 3,
  R4_AMOUNT_DIFFERENCE: 4,
});

function priorityOf(ruleId: string): number | undefined {
  return Object.hasOwn(PRIORITY, ruleId) ? PRIORITY[ruleId as RuleId] : undefined;
}

function reconcileOk(input: EngineInput): ReconciliationResult {
  const outcome = reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
  // Generated inputs are valid engine inputs; an error code here is itself a failure.
  expect(outcome.ok, outcome.ok ? "" : `reconcile returned ${outcome.error}`).toBe(true);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.value;
}

function involves(match: Match, movementId: string): boolean {
  return match.bankMovementId === movementId || match.ledgerMovementId === movementId;
}

function counterpartOf(match: Match, movementId: string): string {
  return match.bankMovementId === movementId ? match.ledgerMovementId : match.bankMovementId;
}

interface Violation {
  readonly anomalyId: string;
  readonly anomalyRule: string;
  readonly movementId: string;
  readonly matchId: string;
  readonly matchRule: string;
  readonly status: string;
  readonly reason: string;
}

function pairKey(rule: string, a: string, b: string): string {
  return a < b ? `${rule}|${a}|${b}` : `${rule}|${b}|${a}`;
}

/**
 * Every (rule, probe, recorded candidate) pair of every Ambiguous_Match. A
 * probe's Match under its rule may come from another movement's ambiguity in
 * which the probe is a recorded candidate (Req 6.4: one Pending_Review Match
 * per distinct recorded pair), so pairs are collected across all anomalies.
 */
function recordedPairs(anomalies: readonly Anomaly[]): ReadonlySet<string> {
  const pairs = new Set<string>();
  for (const anomaly of anomalies) {
    if (anomaly.type !== "Ambiguous_Match") continue;
    const probeId = anomaly.evidence.comparedFields["probe.movementId"];
    if (typeof probeId !== "string") continue;
    for (const id of anomaly.evidence.candidateMovementIds ?? []) pairs.add(pairKey(anomaly.evidence.ruleId, probeId, id));
  }
  return pairs;
}

function ambiguityViolations(anomaly: Anomaly, matches: readonly Match[], pairs: ReadonlySet<string>): Violation[] {
  const rule = anomaly.evidence.ruleId;
  const rulePriority = priorityOf(rule);
  const probeId = anomaly.evidence.comparedFields["probe.movementId"];
  const recorded = new Set(anomaly.evidence.candidateMovementIds ?? []);
  const violations: Violation[] = [];
  const violation = (movementId: string, match: Match, reason: string): Violation => ({
    anomalyId: anomaly.anomalyId,
    anomalyRule: rule,
    movementId,
    matchId: match.matchId,
    matchRule: match.ruleId,
    status: match.status,
    reason,
  });

  // Structural sanity: the anomaly must name a known rule and its probe, and cover probe + recorded candidates.
  if (rulePriority === undefined || typeof probeId !== "string") {
    return [{ anomalyId: anomaly.anomalyId, anomalyRule: rule, movementId: String(probeId), matchId: "", matchRule: "", status: "", reason: "malformed Ambiguous_Match Evidence" }];
  }
  const covered = new Set(anomaly.movementIds);
  const expectedCovered = new Set([probeId, ...recorded]);
  if (covered.size !== expectedCovered.size || [...expectedCovered].some((id) => !covered.has(id))) {
    violations.push({ anomalyId: anomaly.anomalyId, anomalyRule: rule, movementId: probeId, matchId: "", matchRule: "", status: "", reason: "movementIds differ from probe plus recorded candidates" });
  }

  for (const match of matches) {
    const matchPriority = priorityOf(match.ruleId);
    // 1. Lower-priority rules never touch a movement of the anomaly (Req 7.11, 6.2).
    if (matchPriority !== undefined && matchPriority > rulePriority) {
      for (const id of covered) {
        if (involves(match, id)) violations.push(violation(id, match, "lower-priority Match bypasses the ambiguity"));
      }
    }
    // 2. Under the anomaly's own rule the probe only has Pending_Review Matches with recorded candidates.
    if (match.ruleId === rule && involves(match, probeId)) {
      if (match.status !== "Pending_Review") violations.push(violation(probeId, match, "probe Match under the ambiguous rule is not Pending_Review"));
      if (!pairs.has(pairKey(rule, probeId, counterpartOf(match, probeId)))) {
        violations.push(violation(probeId, match, "probe Match under the ambiguous rule is not a recorded ambiguity pair"));
      }
    }
  }
  return violations;
}

function checkAmbiguityNonBypass(input: EngineInput): void {
  const result = reconcileOk(input);
  const pairs = recordedPairs(result.anomalies);
  const violations = result.anomalies
    .filter((a) => a.type === "Ambiguous_Match")
    .flatMap((a) => ambiguityViolations(a, result.matches, pairs));
  expect(violations, "Ambiguous_Match movements bypassed by another Match").toEqual([]);
}

describe("Feature: fiscalbridge-ai, Property 19: Ambiguity non-bypass", () => {
  it("no movement of an Ambiguous_Match belongs to a Match from a lower-priority rule", () => {
    fc.assert(fc.property(engineInputArb(), checkAmbiguityNonBypass), fcConfig);
  });

  it("holds with zero-amount movements flagged for review", () => {
    fc.assert(fc.property(engineInputArb({ zeroAmounts: true }), checkAmbiguityNonBypass), fcConfig);
  });

  it("generated inputs exercise ambiguity above an enabled lower-priority rule (non-vacuity)", () => {
    let ambiguousAboveLower = 0;
    let saturatedAboveLower = 0;
    let lowerMatchesNearby = 0;
    for (const input of fc.sample(engineInputArb(), { seed: fcConfig.seed, numRuns: fcConfig.numRuns })) {
      const result = reconcileOk(input);
      const enabledPriorities = input.config.enabledRules.map((r) => PRIORITY[r]);
      const relevant = result.anomalies.filter((a) => {
        if (a.type !== "Ambiguous_Match") return false;
        const p = priorityOf(a.evidence.ruleId);
        return p !== undefined && enabledPriorities.some((q) => q > p);
      });
      if (relevant.length === 0) continue;
      ambiguousAboveLower += 1;
      if (relevant.some((a) => a.evidence.comparedFields["saturated"] === true)) saturatedAboveLower += 1;
      const lowestAmbiguous = Math.min(...relevant.map((a) => priorityOf(a.evidence.ruleId) ?? 0));
      if (result.matches.some((m) => (priorityOf(m.ruleId) ?? 0) > lowestAmbiguous)) lowerMatchesNearby += 1;
    }
    expect(ambiguousAboveLower, "samples with an Ambiguous_Match above an enabled lower rule").toBeGreaterThan(0);
    expect(saturatedAboveLower, "samples with a saturated Ambiguous_Match above an enabled lower rule").toBeGreaterThan(0);
    expect(lowerMatchesNearby, "samples with lower-priority Matches next to an ambiguity").toBeGreaterThan(0);
  });
});
