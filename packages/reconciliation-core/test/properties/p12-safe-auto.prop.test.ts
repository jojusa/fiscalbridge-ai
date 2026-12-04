/**
 * Feature: fiscalbridge-ai, Property 12: Safe auto-reconciliation
 *
 * For all generated inputs, every Auto_Reconciled Match has equal Currency_Code
 * and zero Amount_Difference (Req 7.3) and satisfies every condition of
 * Requirement 6.17 (Req 7.10): equal Currency_Code (and Scale), equal
 * Signed_Amount, equal Direction, equal Account_Scope_ID, both movements in the
 * Run_Scope, the rule's date condition, each the other's only candidate under
 * the rule, and no membership in an Ambiguous_Match, Potential_Duplicate or
 * Reference_Collision Anomaly or in a saturated candidate list (financial
 * invariants 5 and 7). An equal reference alone never auto-reconciles, every
 * R4_AMOUNT_DIFFERENCE Match is Pending_Review, and no AMOUNT_ZERO-flagged
 * movement is Auto_Reconciled (financial invariant 6).
 *
 * The oracle is computed from the inputs only: a brute-force re-evaluation of
 * the R1–R3 candidate sets over every bank × ledger pair (fine for the small
 * generated inputs), with eligibility, ambiguity and saturation derived from
 * those candidate sets, plus Potential_Duplicate and Reference_Collision
 * signatures recomputed from the movements. Engine anomalies are checked as
 * well, as a second, independent source.
 *
 * **Validates: Requirements 7.3, 7.10, 6.17**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Match, Movement, ReconciliationResult, RuleConfig, RuleId } from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

const PROPERTY_TAG = "Feature: fiscalbridge-ai, Property 12: Safe auto-reconciliation";

/** Rules in priority order (Req 6.1). Only R1–R3 can ever auto-reconcile. */
const RULE_ORDER: readonly RuleId[] = ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"];
const AUTO_CAPABLE: ReadonlySet<RuleId> = new Set<RuleId>(["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE"]);

/** Anomaly_Types whose members are never Auto_Reconciled (Req 6.17, 7.2). */
const BLOCKING_ANOMALY_TYPES: ReadonlySet<string> = new Set(["Ambiguous_Match", "Potential_Duplicate", "Reference_Collision"]);

// ---------------------------------------------------------------- oracle helpers

/** Days from 1970-01-01 for a proleptic Gregorian `YYYY-MM-DD` date (integer arithmetic, no Date). */
function dayNumber(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new Error(`Generated date is not YYYY-MM-DD: ${date}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function dateDifference(bank: Movement, ledger: Movement): number {
  return dayNumber(bank.date) - dayNumber(ledger.date);
}

function sameMoneyKind(bank: Movement, ledger: Movement): boolean {
  return bank.signedAmount.currency === ledger.signedAmount.currency && bank.signedAmount.scale === ledger.signedAmount.scale;
}

function sameNonEmptyReference(bank: Movement, ledger: Movement): boolean {
  return bank.normalizedReference !== "" && bank.normalizedReference === ledger.normalizedReference;
}

/** Date condition of a rule: R1 requires equal dates; R2 and R3 |Date_Difference_Days| ≤ Date_Tolerance_Days. */
function dateConditionHolds(rule: RuleId, bank: Movement, ledger: Movement, config: RuleConfig): boolean {
  const days = Math.abs(dateDifference(bank, ledger));
  return rule === "R1_EXACT" ? days === 0 : days <= config.dateToleranceDays;
}

/**
 * Candidate relation of R1–R3 from Requirement 6.1, evaluated directly on the
 * two movements: equal Currency_Code (and Scale), equal Account_Scope_ID, equal
 * Signed_Amount, the rule's date condition and, for R1 and R2, equal non-empty
 * Normalized_Reference.
 */
function isCandidate(rule: RuleId, bank: Movement, ledger: Movement, config: RuleConfig): boolean {
  if (!sameMoneyKind(bank, ledger) || bank.accountScopeId !== ledger.accountScopeId) return false;
  if (bank.signedAmount.minorUnits !== ledger.signedAmount.minorUnits) return false;
  if (!dateConditionHolds(rule, bank, ledger, config)) return false;
  if (rule === "R1_EXACT" || rule === "R2_REFERENCE") return sameNonEmptyReference(bank, ledger);
  return rule === "R3_AMOUNT_DATE";
}

function byId(a: Movement, b: Movement): number {
  return a.movementId < b.movementId ? -1 : a.movementId > b.movementId ? 1 : 0;
}

interface RuleCandidates {
  /** Movements eligible at the start of the rule (not claimed by a higher-priority rule). */
  readonly eligible: ReadonlySet<string>;
  /** Candidates of each eligible movement, ordered by Movement_ID. */
  readonly candidates: ReadonlyMap<string, readonly Movement[]>;
}

interface Oracle {
  /** Candidate sets per enabled auto-capable rule. */
  readonly perRule: ReadonlyMap<RuleId, RuleCandidates>;
  /** Movements covered by an Ambiguous_Match under R1–R3 (probe or recorded candidate). */
  readonly ambiguous: ReadonlySet<string>;
  /** Saturated movements and every candidate (recorded or not) of a saturated movement under R1–R3. */
  readonly saturationTainted: ReadonlySet<string>;
  /** Potential_Duplicate members recomputed from the movements (Req 6.7). */
  readonly potentialDuplicates: ReadonlySet<string>;
  /** Reference_Collision members recomputed from the movements (Req 6.18). */
  readonly referenceCollisions: ReadonlySet<string>;
}

/**
 * Brute-force re-evaluation of R1–R3 (Req 6.2–6.4, 6.19): per rule, eligible
 * movements are those not claimed by a Match of a higher-priority rule; a
 * movement with ≥ 2 candidates claims itself and its first
 * Max_Candidates_Per_Movement candidates by Movement_ID; a reciprocal-unique
 * pair claims both movements.
 */
function simulateRules(bank: readonly Movement[], ledger: readonly Movement[], config: RuleConfig): Pick<Oracle, "perRule" | "ambiguous" | "saturationTainted"> {
  const enabled = new Set(config.enabledRules);
  const cap = config.maxCandidatesPerMovement;
  const claimed = new Set<string>();
  const ambiguous = new Set<string>();
  const saturationTainted = new Set<string>();
  const perRule = new Map<RuleId, RuleCandidates>();

  for (const rule of RULE_ORDER) {
    if (!AUTO_CAPABLE.has(rule) || !enabled.has(rule)) continue;
    const eligibleBank = bank.filter((m) => !claimed.has(m.movementId));
    const eligibleLedger = ledger.filter((m) => !claimed.has(m.movementId));
    const candidates = new Map<string, Movement[]>();
    for (const b of eligibleBank) {
      candidates.set(b.movementId, eligibleLedger.filter((l) => isCandidate(rule, b, l, config)).sort(byId));
    }
    for (const l of eligibleLedger) {
      candidates.set(l.movementId, eligibleBank.filter((b) => isCandidate(rule, b, l, config)).sort(byId));
    }
    perRule.set(rule, {
      eligible: new Set([...eligibleBank, ...eligibleLedger].map((m) => m.movementId)),
      candidates,
    });

    const newlyClaimed = new Set<string>();
    for (const [id, list] of candidates) {
      if (list.length > cap) {
        saturationTainted.add(id);
        for (const c of list) saturationTainted.add(c.movementId);
      }
      if (list.length >= 2) {
        ambiguous.add(id);
        newlyClaimed.add(id);
        for (const c of list.slice(0, cap)) {
          ambiguous.add(c.movementId);
          newlyClaimed.add(c.movementId);
        }
      }
    }
    for (const b of eligibleBank) {
      const [only, ...rest] = candidates.get(b.movementId) ?? [];
      if (only === undefined || rest.length > 0) continue;
      const back = candidates.get(only.movementId) ?? [];
      if (back.length === 1 && back[0]?.movementId === b.movementId) {
        newlyClaimed.add(b.movementId);
        newlyClaimed.add(only.movementId);
      }
    }
    for (const id of newlyClaimed) claimed.add(id);
  }
  return { perRule, ambiguous, saturationTainted };
}

/** Potential_Duplicate signature (Req 6.7): date, Signed_Amount and Normalized_Reference, or description when empty. */
function duplicateSignature(m: Movement): string {
  const a = m.signedAmount;
  const text = m.normalizedReference !== "" ? `R:${m.normalizedReference}` : `D:${m.description}`;
  return JSON.stringify([m.date, a.currency, a.scale, a.minorUnits.toString(), text]);
}

function groupBy(movements: readonly Movement[], key: (m: Movement) => string | undefined): Map<string, Movement[]> {
  const groups = new Map<string, Movement[]>();
  for (const m of movements) {
    const k = key(m);
    if (k === undefined) continue;
    const group = groups.get(k);
    if (group === undefined) groups.set(k, [m]);
    else group.push(m);
  }
  return groups;
}

/** Potential_Duplicate and Reference_Collision members, per source, from the movements alone (Req 6.7, 6.18). */
function prepassSignatures(bank: readonly Movement[], ledger: readonly Movement[]): Pick<Oracle, "potentialDuplicates" | "referenceCollisions"> {
  const potentialDuplicates = new Set<string>();
  const referenceCollisions = new Set<string>();
  for (const side of [bank, ledger]) {
    for (const group of groupBy(side, duplicateSignature).values()) {
      if (group.length >= 2) for (const m of group) potentialDuplicates.add(m.movementId);
    }
    for (const group of groupBy(side, (m) => (m.normalizedReference === "" ? undefined : m.normalizedReference)).values()) {
      if (group.length < 2) continue;
      // Not all members of one Potential_Duplicate group: more than one duplicate signature in the reference group.
      const signatures = new Set(group.map(duplicateSignature));
      if (signatures.size > 1) for (const m of group) referenceCollisions.add(m.movementId);
    }
  }
  return { potentialDuplicates, referenceCollisions };
}

function buildOracle(input: EngineInput): Oracle {
  return { ...simulateRules(input.bank, input.ledger, input.config), ...prepassSignatures(input.bank, input.ledger) };
}

function isZeroFlagged(m: Movement): boolean {
  return m.signedAmount.minorUnits === 0n || (m.reviewFlags ?? []).includes("AMOUNT_ZERO");
}

function engineBlockingMembers(result: ReconciliationResult): Map<string, Set<string>> {
  const members = new Map<string, Set<string>>();
  for (const anomaly of result.anomalies) {
    if (!BLOCKING_ANOMALY_TYPES.has(anomaly.type)) continue;
    for (const id of [...anomaly.movementIds, ...anomaly.evidence.movementIds, ...(anomaly.evidence.candidateMovementIds ?? [])]) {
      const types = members.get(id);
      if (types === undefined) members.set(id, new Set([anomaly.type]));
      else types.add(anomaly.type);
    }
  }
  return members;
}

// ---------------------------------------------------------------- property

interface CheckStats {
  auto: number;
  autoR3: number;
}

function checkSafeAutoReconciliation(input: EngineInput, stats: CheckStats): void {
  const { bank, ledger, config } = input;
  const outcome = reconcile(bank, ledger, config, RECONCILE_OPTIONS);
  if (!outcome.ok) throw new Error(`reconcile failed on a valid generated input: ${outcome.error}`);
  const result = outcome.value;

  const bankById = new Map(bank.map((m) => [m.movementId, m]));
  const ledgerById = new Map(ledger.map((m) => [m.movementId, m]));
  const oracle = buildOracle(input);
  const blocking = engineBlockingMembers(result);
  const enabled = new Set(config.enabledRules);

  for (const match of result.matches) {
    // Req 7.10: every R4_AMOUNT_DIFFERENCE Match is Pending_Review.
    if (match.ruleId === "R4_AMOUNT_DIFFERENCE") {
      expect(match.status, `R4 Match ${match.matchId} must be Pending_Review`).toBe("Pending_Review");
    }
    if (match.status !== "Auto_Reconciled") continue;
    stats.auto += 1;
    if (match.ruleId === "R3_AMOUNT_DATE") stats.autoR3 += 1;
    checkAutoMatch(match, { bankById, ledgerById, oracle, blocking, enabled, config });
  }
}

interface AutoContext {
  readonly bankById: ReadonlyMap<string, Movement>;
  readonly ledgerById: ReadonlyMap<string, Movement>;
  readonly oracle: Oracle;
  readonly blocking: ReadonlyMap<string, ReadonlySet<string>>;
  readonly enabled: ReadonlySet<RuleId>;
  readonly config: RuleConfig;
}

function checkAutoMatch(match: Match, ctx: AutoContext): void {
  const label = `Auto_Reconciled Match ${match.matchId} (${match.ruleId}, ${match.bankMovementId} ↔ ${match.ledgerMovementId})`;
  const rule = match.ruleId as RuleId;

  // The rule may auto-reconcile: R1, R2, or R3 with r3AutoAccept; never R4; and the rule is enabled.
  expect(AUTO_CAPABLE.has(rule), `${label}: rule cannot auto-reconcile`).toBe(true);
  expect(ctx.enabled.has(rule), `${label}: rule is not enabled`).toBe(true);
  if (rule === "R3_AMOUNT_DATE") expect(ctx.config.r3AutoAccept, `${label}: R3 auto without r3AutoAccept`).toBe(true);

  // Both movements belong to the Run_Scope, on the right side.
  const bank = ctx.bankById.get(match.bankMovementId);
  const ledger = ctx.ledgerById.get(match.ledgerMovementId);
  expect(bank, `${label}: bank movement not in the bank input`).toBeDefined();
  expect(ledger, `${label}: ledger movement not in the ledger input`).toBeDefined();
  if (bank === undefined || ledger === undefined) return;

  // Equal Currency_Code and Scale, equal non-zero Signed_Amount, equal Direction, equal Account_Scope_ID.
  expect(bank.signedAmount.currency, `${label}: Currency_Code differs`).toBe(ledger.signedAmount.currency);
  expect(bank.signedAmount.scale, `${label}: Scale differs`).toBe(ledger.signedAmount.scale);
  expect(bank.signedAmount.minorUnits, `${label}: Signed_Amount differs`).toBe(ledger.signedAmount.minorUnits);
  expect(bank.direction, `${label}: Direction differs`).toBe(ledger.direction);
  expect(bank.accountScopeId, `${label}: Account_Scope_ID differs`).toBe(ledger.accountScopeId);

  // Req 7.3: zero Amount_Difference recorded in Evidence, in the shared currency.
  const difference = match.evidence.amountDifference;
  expect(difference, `${label}: Evidence lacks Amount_Difference`).toBeDefined();
  expect(difference?.minorUnits, `${label}: Amount_Difference is not zero`).toBe(0n);
  expect(difference?.currency, `${label}: Amount_Difference currency differs`).toBe(bank.signedAmount.currency);

  // Rule's date condition (R1 equal date; R2, R3 within Date_Tolerance_Days) and, for R1/R2, equal non-empty reference.
  expect(dateConditionHolds(rule, bank, ledger, ctx.config), `${label}: date condition fails`).toBe(true);
  if (rule === "R1_EXACT" || rule === "R2_REFERENCE") {
    expect(sameNonEmptyReference(bank, ledger), `${label}: reference condition fails`).toBe(true);
  }

  // Each is the other's only candidate under the rule, both eligible at the rule's start.
  const sets = ctx.oracle.perRule.get(rule);
  expect(sets, `${label}: oracle did not evaluate the rule`).toBeDefined();
  if (sets === undefined) return;
  expect(sets.eligible.has(bank.movementId), `${label}: bank movement was claimed by a higher-priority rule`).toBe(true);
  expect(sets.eligible.has(ledger.movementId), `${label}: ledger movement was claimed by a higher-priority rule`).toBe(true);
  expect((sets.candidates.get(bank.movementId) ?? []).map((m) => m.movementId), `${label}: bank candidates`).toStrictEqual([ledger.movementId]);
  expect((sets.candidates.get(ledger.movementId) ?? []).map((m) => m.movementId), `${label}: ledger candidates`).toStrictEqual([bank.movementId]);

  for (const m of [bank, ledger]) {
    const id = m.movementId;
    // Financial invariant 6: no AMOUNT_ZERO-flagged movement.
    expect(isZeroFlagged(m), `${label}: ${id} is zero-amount / AMOUNT_ZERO`).toBe(false);
    // No Ambiguous_Match, Potential_Duplicate or Reference_Collision membership (engine anomalies).
    expect([...(ctx.blocking.get(id) ?? [])], `${label}: ${id} belongs to blocking anomalies`).toStrictEqual([]);
    // Same, recomputed from the inputs.
    expect(ctx.oracle.ambiguous.has(id), `${label}: ${id} is ambiguous under R1–R3 (oracle)`).toBe(false);
    expect(ctx.oracle.potentialDuplicates.has(id), `${label}: ${id} is a Potential_Duplicate (oracle)`).toBe(false);
    expect(ctx.oracle.referenceCollisions.has(id), `${label}: ${id} is in a Reference_Collision (oracle)`).toBe(false);
    // Financial invariant 5: not saturated, not a candidate of a saturated movement.
    expect(ctx.oracle.saturationTainted.has(id), `${label}: ${id} is in a saturated candidate list (oracle)`).toBe(false);
  }
}

describe(PROPERTY_TAG, () => {
  it("every Auto_Reconciled Match satisfies Req 6.17 and every R4 Match is Pending_Review", () => {
    const stats: CheckStats = { auto: 0, autoR3: 0 };
    fc.assert(
      fc.property(engineInputArb(), (input) => {
        checkSafeAutoReconciliation(input, stats);
      }),
      fcConfig,
    );
    // Non-vacuity: the generators must produce Auto_Reconciled Matches to check.
    expect(stats.auto).toBeGreaterThan(0);
  });

  it("holds with zero-amount movements flagged AMOUNT_ZERO (accept-for-review policy)", () => {
    const stats: CheckStats = { auto: 0, autoR3: 0 };
    fc.assert(
      fc.property(engineInputArb({ zeroAmounts: true }), (input) => {
        checkSafeAutoReconciliation(input, stats);
      }),
      fcConfig,
    );
    expect(stats.auto).toBeGreaterThan(0);
  });
});
