/**
 * Feature: fiscalbridge-ai, Property 11: No auto-approval of ambiguity
 *
 * For all generated inputs, every Match covered by an Ambiguous_Match,
 * Potential_Duplicate or Reference_Collision Anomaly has Match_Status
 * Pending_Review.
 *
 * **Validates: Requirements 7.2**
 * (financial invariant §5: no Auto_Reconciled Match for a saturated movement
 * or for any of its candidates, recorded or not; invariant §7: no
 * Auto_Reconciled Match for a movement in an Ambiguous_Match,
 * Potential_Duplicate, Reference_Collision or saturated candidate list)
 *
 * Unrecorded candidates of a saturated movement do not appear in any Evidence,
 * so this test computes every movement's candidate set per rule by brute force
 * over the (small) generated input, independently of the engine's indexes:
 *  - eligibility under rule R: the movement belongs to no Match of a rule with
 *    higher priority than R (Req 6.2);
 *  - pairs need equal Currency_Code, Scale and Account_Scope_ID (Req 6.1);
 *  - R1: equal Signed_Amount, equal date, equal non-empty Normalized_Reference;
 *    R2: equal Signed_Amount, equal non-empty Normalized_Reference, |days| ≤ tolerance;
 *    R3: equal Signed_Amount, |days| ≤ tolerance;
 *    R4: equal Direction, equal non-empty Normalized_Reference,
 *        0 < |diff| ≤ limit (0 when unset), bps when set, |days| ≤ tolerance.
 * The oracle is cross-checked against every Ambiguous_Match Evidence
 * (`candidateTotal`, `saturated`), so a wrong oracle fails loudly instead of
 * making the property vacuous.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  RULE_IDS,
  type Anomaly,
  type Match,
  type Movement,
  type ReconciliationResult,
  type RuleConfig,
  type RuleId,
} from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

const MS_PER_DAY = 86_400_000;
const FLAGGING_TYPES: ReadonlySet<Anomaly["type"]> = new Set<Anomaly["type"]>([
  "Ambiguous_Match",
  "Potential_Duplicate",
  "Reference_Collision",
]);

// ---------------------------------------------------------------- brute-force oracle

/** Calendar day number of a `YYYY-MM-DD` date (test oracle only, independent of the engine). */
function dayOf(date: string): number {
  const [y, m, d] = date.split("-").map((part) => Number.parseInt(part, 10));
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) / MS_PER_DAY;
}

function absBig(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function isCandidate(rule: RuleId, bank: Movement, ledger: Movement, config: RuleConfig): boolean {
  const b = bank.signedAmount;
  const l = ledger.signedAmount;
  if (b.currency !== l.currency || b.scale !== l.scale) return false;
  if (bank.accountScopeId !== ledger.accountScopeId) return false;
  const days = Math.abs(dayOf(bank.date) - dayOf(ledger.date));
  const sameRef = bank.normalizedReference !== "" && bank.normalizedReference === ledger.normalizedReference;
  const sameAmount = b.minorUnits === l.minorUnits;
  switch (rule) {
    case "R1_EXACT":
      return sameAmount && sameRef && days === 0;
    case "R2_REFERENCE":
      return sameAmount && sameRef && days <= config.dateToleranceDays;
    case "R3_AMOUNT_DATE":
      return sameAmount && days <= config.dateToleranceDays;
    case "R4_AMOUNT_DIFFERENCE": {
      if (bank.direction !== ledger.direction || !sameRef || days > config.dateToleranceDays) return false;
      const diff = absBig(b.minorUnits - l.minorUnits);
      const limit = config.amountDifferenceLimit[b.currency] ?? 0n;
      if (diff === 0n || diff > limit) return false;
      const bps = config.amountDifferenceLimitBps?.[b.currency];
      if (bps === undefined) return true;
      const larger = absBig(b.minorUnits) > absBig(l.minorUnits) ? absBig(b.minorUnits) : absBig(l.minorUnits);
      return diff * 10_000n <= BigInt(bps) * larger;
    }
  }
}

interface Saturation {
  readonly rule: RuleId;
  readonly movementId: string;
  readonly total: number;
  readonly candidateIds: readonly string[];
}

interface Oracle {
  /** Candidate count per rule and probe Movement_ID (eligible probes with ≥ 1 candidate). */
  readonly totals: ReadonlyMap<string, number>;
  readonly saturations: readonly Saturation[];
}

function oracleKey(rule: RuleId, movementId: string): string {
  return `${rule}|${movementId}`;
}

/**
 * Candidate sets per enabled rule, with eligibility taken from the engine's own
 * Matches: a movement is eligible for rule R when it belongs to no Match of a
 * higher-priority rule.
 */
function bruteForce(input: EngineInput, matches: readonly Match[]): Oracle {
  const { bank, ledger, config } = input;
  const enabled = new Set<RuleId>(config.enabledRules);
  const totals = new Map<string, number>();
  const saturations: Saturation[] = [];
  const claimed = new Set<string>();
  for (const rule of RULE_IDS) {
    if (enabled.has(rule)) {
      const eligibleBank = bank.filter((m) => !claimed.has(m.movementId));
      const eligibleLedger = ledger.filter((m) => !claimed.has(m.movementId));
      const probe = (m: Movement, opposite: readonly Movement[], asBank: boolean): void => {
        const candidateIds = opposite
          .filter((o) => (asBank ? isCandidate(rule, m, o, config) : isCandidate(rule, o, m, config)))
          .map((o) => o.movementId);
        if (candidateIds.length === 0) return;
        totals.set(oracleKey(rule, m.movementId), candidateIds.length);
        if (candidateIds.length > config.maxCandidatesPerMovement) {
          saturations.push({ rule, movementId: m.movementId, total: candidateIds.length, candidateIds });
        }
      };
      for (const m of eligibleBank) probe(m, eligibleLedger, true);
      for (const m of eligibleLedger) probe(m, eligibleBank, false);
    }
    for (const match of matches) {
      if (match.ruleId !== rule) continue;
      claimed.add(match.bankMovementId);
      claimed.add(match.ledgerMovementId);
    }
  }
  return { totals, saturations };
}

// ---------------------------------------------------------------- property

interface Violation {
  readonly matchId: string;
  readonly ruleId: string;
  readonly status: string;
  readonly movementId: string;
  readonly reason: string;
}

function reconcileOk(input: EngineInput): ReconciliationResult {
  const outcome = reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
  // Generated inputs are valid engine inputs; an error code here is itself a failure.
  expect(outcome.ok, outcome.ok ? "" : `reconcile returned ${outcome.error}`).toBe(true);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.value;
}

/** The oracle must agree with every Ambiguous_Match Evidence the engine recorded. */
function checkOracleAgreesWithEvidence(result: ReconciliationResult, oracle: Oracle, cap: number): void {
  const disagreements: string[] = [];
  for (const anomaly of result.anomalies) {
    if (anomaly.type !== "Ambiguous_Match") continue;
    const probeId = anomaly.evidence.comparedFields["probe.movementId"];
    const rule = anomaly.evidence.ruleId as RuleId;
    const expected = typeof probeId === "string" ? oracle.totals.get(oracleKey(rule, probeId)) : undefined;
    if (expected !== anomaly.evidence.candidateTotal) {
      disagreements.push(`${anomaly.anomalyId}: candidateTotal ${String(anomaly.evidence.candidateTotal)}, oracle ${String(expected)}`);
    }
    if (anomaly.evidence.comparedFields["saturated"] !== (expected !== undefined && expected > cap)) {
      disagreements.push(`${anomaly.anomalyId}: saturated flag disagrees with oracle total ${String(expected)}`);
    }
  }
  for (const s of oracle.saturations) {
    const recorded = result.anomalies.some(
      (a) =>
        a.type === "Ambiguous_Match" &&
        a.evidence.ruleId === s.rule &&
        a.evidence.comparedFields["probe.movementId"] === s.movementId,
    );
    if (!recorded) disagreements.push(`${s.rule} ${s.movementId}: saturated (${String(s.total)}) but no Ambiguous_Match`);
  }
  expect(disagreements, "brute-force candidate oracle disagrees with Ambiguous_Match Evidence").toEqual([]);
}

function checkNoAutoAmbiguity(input: EngineInput): void {
  const result = reconcileOk(input);
  const oracle = bruteForce(input, result.matches);
  checkOracleAgreesWithEvidence(result, oracle, input.config.maxCandidatesPerMovement);

  // Req 7.2: movements covered by an Ambiguous_Match (probe and recorded
  // candidates, i.e. movementIds plus candidateMovementIds), Potential_Duplicate
  // or Reference_Collision Anomaly.
  const reasons = new Map<string, string>();
  const flag = (id: string, reason: string): void => {
    if (!reasons.has(id)) reasons.set(id, reason);
  };
  for (const anomaly of result.anomalies) {
    if (!FLAGGING_TYPES.has(anomaly.type)) continue;
    for (const id of anomaly.movementIds) flag(id, `${anomaly.type} ${anomaly.anomalyId}`);
    for (const id of anomaly.evidence.candidateMovementIds ?? []) flag(id, `${anomaly.type} ${anomaly.anomalyId} candidate`);
  }
  // Invariant §5: saturated movements and every candidate they had, recorded or not.
  for (const s of oracle.saturations) {
    flag(s.movementId, `saturated under ${s.rule} (${String(s.total)} candidates)`);
    for (const id of s.candidateIds) flag(id, `candidate of saturated ${s.movementId} under ${s.rule}`);
  }

  const violations: Violation[] = [];
  for (const match of result.matches) {
    for (const movementId of [match.bankMovementId, match.ledgerMovementId]) {
      const reason = reasons.get(movementId);
      if (reason !== undefined && match.status !== "Pending_Review") {
        violations.push({ matchId: match.matchId, ruleId: match.ruleId, status: match.status, movementId, reason });
      }
    }
  }
  expect(violations, "Matches covered by ambiguity, duplicates, collisions or saturation that are not Pending_Review").toEqual([]);
}

describe("Feature: fiscalbridge-ai, Property 11: No auto-approval of ambiguity", () => {
  it("every Match covered by Ambiguous_Match, Potential_Duplicate, Reference_Collision or saturation is Pending_Review", () => {
    fc.assert(fc.property(engineInputArb(), checkNoAutoAmbiguity), fcConfig);
  });

  it("holds with zero-amount movements flagged for review", () => {
    fc.assert(fc.property(engineInputArb({ zeroAmounts: true }), checkNoAutoAmbiguity), fcConfig);
  });

  it("generated inputs exercise saturation with unrecorded candidates (non-vacuity)", () => {
    let saturated = 0;
    let unrecorded = 0;
    for (const input of fc.sample(engineInputArb(), { seed: fcConfig.seed, numRuns: fcConfig.numRuns })) {
      const result = reconcileOk(input);
      const oracle = bruteForce(input, result.matches);
      if (oracle.saturations.length > 0) saturated += 1;
      const recorded = new Set(result.anomalies.flatMap((a) => a.evidence.candidateMovementIds ?? []));
      if (oracle.saturations.some((s) => s.candidateIds.some((id) => !recorded.has(id)))) unrecorded += 1;
    }
    expect(saturated, "samples with a saturated movement").toBeGreaterThan(0);
    expect(unrecorded, "samples with an unrecorded candidate of a saturated movement").toBeGreaterThan(0);
  });
});
