import {
  RULE_IDS,
  abs,
  sameCurrency,
  sub,
  type Anomaly,
  type Match,
  type MatchStatus,
  type Movement,
  type RuleConfig,
  type RuleId,
} from "@fiscalbridge/financial-contracts";
import { amountDifferenceLimitBpsOf, amountDifferenceLimitOf } from "./config.js";
import { RULE_CONFIDENCE, ambiguityEvidence, pairEvidence } from "./evidence.js";
import { anomalyId, matchId } from "./ids.js";
import {
  amountKey,
  amountRefKey,
  directionRefKey,
  queryWindow,
  windowByDay,
  type BucketIndex,
  type CandidateIndexes,
  type IndexKey,
  type IndexedMovement,
  type MovementBucket,
  type SideIndex,
} from "./indexes.js";
import type { PrepassResult } from "./prepass.js";

/*
 * Rules R1–R4 (design §3.3 "Rule precedence and selection"; Requirements 6.1–6.5,
 * 6.10, 6.17, 6.19, 6.20; financial invariants 5 and 7).
 *
 * Per rule, in priority order R1 → R4, enabled rules only:
 *  1. Eligibility (Req 6.2). Movements claimed by a Match of a higher-priority
 *     rule are removed from the rule's candidate indexes and are not probed.
 *     Every movement covered by an Ambiguous_Match also has a Pending_Review
 *     Match, so "claimed" includes all of them.
 *  2. Candidates. Every eligible movement of both sides is probed against the
 *     opposite side's eligible index bucket (same currency and
 *     Account_Scope_ID, Req 6.1) inside the ±tolerance date window:
 *       R1 byAmountRef, tolerance 0;  R2 byAmountRef, Date_Tolerance_Days;
 *       R3 byAmount, Date_Tolerance_Days;
 *       R4 byDirectionRef, Date_Tolerance_Days, then per candidate
 *          0 < |Amount_Difference| ≤ Amount_Difference_Limit (0 when not
 *          configured, so no R4 for that currency) and, when configured,
 *          |diff| × 10,000 ≤ bps × max(|bank|, |ledger|), bigint only.
 *     Every candidate relation is symmetric, so probing both sides yields each
 *     movement's own candidate count.
 *  3. Ambiguity (Req 6.4, 6.19). A movement with ≥ 2 candidates gets one
 *     Ambiguous_Match Anomaly listing the first Max_Candidates_Per_Movement
 *     candidates by Movement_ID plus the total count, and one Pending_Review
 *     Match per distinct recorded pair (deduplicated by Match ID).
 *  4. Reciprocal-unique pairs (Req 6.3). A bank and a ledger movement that are
 *     each other's only candidate get one Match with the rule's
 *     Confidence_Level and status (R1, R2 Auto_Reconciled; R3 Pending_Review
 *     unless r3AutoAccept; R4 always Pending_Review plus an Amount_Difference
 *     Anomaly, Req 6.5). Auto_Reconciled is then re-checked by
 *     `autoReconcileAllowed` (Req 6.17, invariant 7) and downgraded to
 *     Pending_Review when any condition fails.
 *
 * Saturation (invariant 5). When a movement has more candidates than the cap,
 * automatic reconciliation is forbidden for it (it is ambiguous, so it only
 * gets Pending_Review Matches) and for every candidate it had, recorded or
 * not. Unrecorded candidates are never listed: for R1–R3 the candidate set of
 * a probe is exactly the eligible members of one bucket inside one date
 * window, so the engine stores only the probe's (bucket key, day) and, after
 * the probe pass, sweeps each affected bucket once against the sorted window
 * centres. Work per rule is O(bucket size + centres), never probes × window.
 * Marked movements stay eligible for lower-priority rules (their review is
 * mandatory, not their exclusion), but no Match involving them is ever
 * Auto_Reconciled. R4 needs no marking: it is the last rule and its Matches
 * are always Pending_Review.
 *
 * Zero-amount movements (invariant 6, `AMOUNT_ZERO` review flag) take part in
 * candidate search, so they still surface ambiguity and review proposals, but
 * no Match involving them is Auto_Reconciled.
 *
 * Determinism (Req 6.20). All decisions of one rule are computed from the
 * eligibility at the start of that rule, so probe order is irrelevant; IDs come
 * from the rule ID or Anomaly_Type plus the sorted Movement_IDs; candidate
 * lists are ordered by Movement_ID; outputs are sorted by ID.
 */

/** Outcome of `applyRules`. */
export interface RulesOutcome {
  /** Every Match created by R1–R4, sorted by Match ID. */
  readonly matches: readonly Match[];
  /** Ambiguous_Match and Amount_Difference anomalies, sorted by Anomaly ID. */
  readonly anomalies: readonly Anomaly[];
  /** Movements that belong to at least one Match. */
  readonly claimedMovementIds: ReadonlySet<string>;
  /** Movements covered by at least one Ambiguous_Match Anomaly (probe or recorded candidate). */
  readonly ambiguousMovementIds: ReadonlySet<string>;
  /** Movements whose candidate list under some rule exceeded Max_Candidates_Per_Movement. */
  readonly saturatedMovementIds: ReadonlySet<string>;
  /** Candidates (recorded or not) of a saturated movement under R1–R3: never Auto_Reconciled. */
  readonly saturationCandidateIds: ReadonlySet<string>;
}

/** Flags that forbid Auto_Reconciled for a movement (Req 6.7, 6.17, 6.18; invariants 5, 6). */
export interface ReviewFlags {
  readonly potentialDuplicateIds: ReadonlySet<string>;
  readonly referenceCollisionIds: ReadonlySet<string>;
  readonly ambiguousMovementIds: ReadonlySet<string>;
  readonly saturatedMovementIds: ReadonlySet<string>;
  readonly saturationCandidateIds: ReadonlySet<string>;
}

interface RuleSpec {
  readonly id: RuleId;
  readonly index: (side: SideIndex) => BucketIndex;
  readonly key: (m: Movement) => IndexKey | undefined;
}

const RULE_SPECS: Readonly<Record<RuleId, RuleSpec>> = Object.freeze({
  R1_EXACT: { id: "R1_EXACT", index: (s) => s.byAmountRef, key: amountRefKey },
  R2_REFERENCE: { id: "R2_REFERENCE", index: (s) => s.byAmountRef, key: amountRefKey },
  R3_AMOUNT_DATE: { id: "R3_AMOUNT_DATE", index: (s) => s.byAmount, key: amountKey },
  R4_AMOUNT_DIFFERENCE: { id: "R4_AMOUNT_DIFFERENCE", index: (s) => s.byDirectionRef, key: directionRefKey },
});

/** Smallest valid Max_Candidates_Per_Movement (Req 6.13). */
const MIN_CAP = 2;

function effectiveCap(value: number): number {
  // The Rule_Config is validated before the engine runs (2–100); this only keeps a
  // value that skipped validation from breaking the ambiguity bound.
  return Number.isSafeInteger(value) && value >= MIN_CAP ? value : MIN_CAP;
}

/** Date_Tolerance_Days of a rule: R1 requires equal dates. */
export function ruleTolerance(rule: RuleId, config: RuleConfig): number {
  return rule === "R1_EXACT" ? 0 : config.dateToleranceDays;
}

/** Match_Status a rule assigns to a reciprocal-unique pair before the Auto_Reconciled guard. */
export function uniquePairStatus(rule: RuleId, config: RuleConfig): MatchStatus {
  switch (rule) {
    case "R1_EXACT":
    case "R2_REFERENCE":
      return "Auto_Reconciled";
    case "R3_AMOUNT_DATE":
      return config.r3AutoAccept ? "Auto_Reconciled" : "Pending_Review";
    case "R4_AMOUNT_DIFFERENCE":
      return "Pending_Review";
  }
}

function isZeroFlagged(m: Movement): boolean {
  return m.signedAmount.minorUnits === 0n || (m.reviewFlags ?? []).includes("AMOUNT_ZERO");
}

function isFlagged(id: string, flags: ReviewFlags): boolean {
  return (
    flags.potentialDuplicateIds.has(id) ||
    flags.referenceCollisionIds.has(id) ||
    flags.ambiguousMovementIds.has(id) ||
    flags.saturatedMovementIds.has(id) ||
    flags.saturationCandidateIds.has(id)
  );
}

/**
 * Auto_Reconciled guard (Requirement 6.17, financial invariant 7). True only
 * when the rule may auto-reconcile, both movements have equal Currency_Code and
 * Scale, equal non-zero Signed_Amount, equal Direction and equal
 * Account_Scope_ID, the rule's reference and date conditions hold, neither
 * carries the AMOUNT_ZERO review flag, and neither belongs to a
 * Potential_Duplicate, Reference_Collision, Ambiguous_Match or saturated
 * candidate list. Reciprocal uniqueness is established by the caller.
 */
export function autoReconcileAllowed(
  rule: RuleId,
  bank: IndexedMovement,
  ledger: IndexedMovement,
  config: RuleConfig,
  flags: ReviewFlags,
): boolean {
  if (uniquePairStatus(rule, config) !== "Auto_Reconciled") return false;
  const b = bank.movement;
  const l = ledger.movement;
  if (!sameCurrency(b.signedAmount, l.signedAmount)) return false;
  if (b.signedAmount.minorUnits !== l.signedAmount.minorUnits) return false;
  if (isZeroFlagged(b) || isZeroFlagged(l)) return false;
  if (b.direction !== l.direction || b.accountScopeId !== l.accountScopeId) return false;
  const days = bank.day - ledger.day;
  if (Math.abs(days) > ruleTolerance(rule, config)) return false;
  if (rule === "R1_EXACT" || rule === "R2_REFERENCE") {
    if (b.normalizedReference === "" || b.normalizedReference !== l.normalizedReference) return false;
  }
  return !isFlagged(b.movementId, flags) && !isFlagged(l.movementId, flags);
}

/**
 * R4 amount condition for a pair already sharing currency, Account_Scope_ID,
 * Direction and Normalized_Reference: 0 < |diff| ≤ limit and, when `bps` is
 * set, |diff| × 10,000 ≤ bps × max(|bank|, |ledger|). Integer arithmetic only.
 */
export function r4AmountAccepts(bank: Movement, ledger: Movement, limit: bigint, bps: number | undefined): boolean {
  if (bank.direction !== ledger.direction) return false;
  const difference = sub(bank.signedAmount, ledger.signedAmount);
  if (!difference.ok) return false;
  const magnitude = abs(difference.value).minorUnits;
  if (magnitude === 0n || magnitude > limit) return false;
  if (bps === undefined) return true;
  const bankAbs = abs(bank.signedAmount).minorUnits;
  const ledgerAbs = abs(ledger.signedAmount).minorUnits;
  const larger = bankAbs > ledgerAbs ? bankAbs : ledgerAbs;
  return magnitude * 10_000n <= BigInt(bps) * larger;
}

// ---------------------------------------------------------------- eligibility

function compareIds(a: IndexedMovement, b: IndexedMovement): number {
  const x = a.movement.movementId;
  const y = b.movement.movementId;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The index without claimed movements; buckets left untouched when none of their members is claimed. */
function eligibleIndex(index: BucketIndex, claimed: ReadonlySet<string>): BucketIndex {
  if (claimed.size === 0) return index;
  const result = new Map<IndexKey, MovementBucket>();
  for (const [key, bucket] of index) {
    if (!bucket.byId.some((e) => claimed.has(e.movement.movementId))) {
      result.set(key, bucket);
      continue;
    }
    const byId = bucket.byId.filter((e) => !claimed.has(e.movement.movementId));
    if (byId.length === 0) continue;
    const byDay = bucket.byDay.filter((e) => !claimed.has(e.movement.movementId));
    result.set(key, { byId, byDay });
  }
  return result;
}

// ---------------------------------------------------------------- probing

interface ProbeResult {
  readonly probe: IndexedMovement;
  readonly key: IndexKey;
  readonly total: number;
  /** First `cap` candidates by Movement_ID. */
  readonly recorded: readonly IndexedMovement[];
}

interface RuleContext {
  readonly rule: RuleSpec;
  readonly config: RuleConfig;
  readonly tolerance: number;
  readonly cap: number;
}

function orient(probe: IndexedMovement, candidate: IndexedMovement): [IndexedMovement, IndexedMovement] {
  return probe.side === "bank" ? [probe, candidate] : [candidate, probe];
}

/** R4 candidates: window members that satisfy the amount condition, counted fully, first `cap` kept by Movement_ID. */
function r4Candidates(ctx: RuleContext, probe: IndexedMovement, bucket: MovementBucket | undefined): {
  total: number;
  recorded: IndexedMovement[];
} {
  const currency = probe.movement.signedAmount.currency;
  const limit = amountDifferenceLimitOf(ctx.config, currency);
  if (limit <= 0n) return { total: 0, recorded: [] };
  const bps = amountDifferenceLimitBpsOf(ctx.config, currency);
  let total = 0;
  let kept: IndexedMovement[] = [];
  for (const candidate of windowByDay(bucket, probe.day, ctx.tolerance)) {
    const [bank, ledger] = orient(probe, candidate);
    if (!r4AmountAccepts(bank.movement, ledger.movement, limit, bps)) continue;
    total += 1;
    kept.push(candidate);
    // Bounded selection: never keep more than 2 × cap entries.
    if (kept.length >= 2 * ctx.cap) kept = kept.sort(compareIds).slice(0, ctx.cap);
  }
  return { total, recorded: kept.sort(compareIds).slice(0, ctx.cap) };
}

function probeSide(
  ctx: RuleContext,
  probes: readonly IndexedMovement[],
  opposite: BucketIndex,
  claimed: ReadonlySet<string>,
): Map<string, ProbeResult> {
  const results = new Map<string, ProbeResult>();
  for (const probe of probes) {
    if (claimed.has(probe.movement.movementId)) continue;
    const key = ctx.rule.key(probe.movement);
    if (key === undefined) continue;
    const bucket = opposite.get(key);
    if (bucket === undefined) continue;
    let found: { readonly total: number; readonly recorded: readonly IndexedMovement[] };
    if (ctx.rule.id === "R4_AMOUNT_DIFFERENCE") {
      found = r4Candidates(ctx, probe, bucket);
    } else {
      // R1–R3: the candidates are exactly the eligible bucket members in the window.
      const window = queryWindow(bucket, probe.day, ctx.tolerance, ctx.cap);
      found = { total: window.total, recorded: window.candidates };
    }
    if (found.total === 0) continue;
    results.set(probe.movement.movementId, { probe, key, total: found.total, recorded: found.recorded });
  }
  return results;
}

/**
 * Marks every opposite-side member of `opposite` that lies in the date window
 * of a saturated probe: exactly the candidates of saturated R1–R3 probes.
 * One sweep per affected bucket over its day-sorted members and the sorted
 * window centres.
 */
function markSaturationCandidates(
  saturated: readonly ProbeResult[],
  opposite: BucketIndex,
  tolerance: number,
  marked: Set<string>,
): void {
  const centres = new Map<IndexKey, number[]>();
  for (const result of saturated) {
    const list = centres.get(result.key);
    if (list === undefined) centres.set(result.key, [result.probe.day]);
    else list.push(result.probe.day);
  }
  for (const [key, days] of centres) {
    const bucket = opposite.get(key);
    if (bucket === undefined) continue;
    days.sort((a, b) => a - b);
    let next = 0;
    for (const member of bucket.byDay) {
      while (next < days.length && (days[next] ?? 0) < member.day - tolerance) next += 1;
      const centre = days[next];
      if (centre !== undefined && centre <= member.day + tolerance) marked.add(member.movement.movementId);
    }
  }
}

// ---------------------------------------------------------------- outputs

function makeMatch(rule: RuleId, bank: IndexedMovement, ledger: IndexedMovement, status: MatchStatus): Match {
  const evidence = pairEvidence(rule, bank, ledger);
  return {
    matchId: matchId(rule, evidence.movementIds),
    ruleId: rule,
    bankMovementId: bank.movement.movementId,
    ledgerMovementId: ledger.movement.movementId,
    evidence,
    confidenceLevel: RULE_CONFIDENCE[rule],
    status,
  };
}

function amountDifferenceAnomaly(match: Match): Anomaly {
  const movementIds = [...match.evidence.movementIds];
  return {
    anomalyId: anomalyId("Amount_Difference", movementIds),
    type: "Amount_Difference",
    movementIds,
    evidence: match.evidence,
  };
}

function ambiguousAnomaly(rule: RuleId, result: ProbeResult): Anomaly {
  const evidence = ambiguityEvidence(rule, result.probe, result.recorded, result.total);
  const movementIds = [...evidence.movementIds];
  return { anomalyId: anomalyId("Ambiguous_Match", movementIds), type: "Ambiguous_Match", movementIds, evidence };
}

/** Items sorted by code unit order of `key` (keys are unique IDs, so the order is total). Each key is read once. */
function byKey<T>(items: Iterable<T>, key: (item: T) => string): T[] {
  const keyed = Array.from(items, (item) => ({ key: key(item), item }));
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.map((entry) => entry.item);
}

// ---------------------------------------------------------------- driver

interface MutableState {
  readonly matches: Map<string, Match>;
  readonly anomalies: Map<string, Anomaly>;
  readonly claimed: Set<string>;
  readonly ambiguous: Set<string>;
  readonly saturated: Set<string>;
  readonly saturationCandidates: Set<string>;
}

function addMatch(state: MutableState, match: Match): void {
  if (state.matches.has(match.matchId)) return;
  state.matches.set(match.matchId, match);
  if (match.ruleId === "R4_AMOUNT_DIFFERENCE") {
    const anomaly = amountDifferenceAnomaly(match);
    state.anomalies.set(anomaly.anomalyId, anomaly);
  }
}

function runRule(
  ctx: RuleContext,
  indexes: CandidateIndexes,
  prepass: PrepassResult,
  state: MutableState,
): void {
  const rule = ctx.rule.id;
  const bankIndex = eligibleIndex(ctx.rule.index(indexes.bank), state.claimed);
  const ledgerIndex = eligibleIndex(ctx.rule.index(indexes.ledger), state.claimed);
  const bankResults = probeSide(ctx, indexes.bank.movements, ledgerIndex, state.claimed);
  const ledgerResults = probeSide(ctx, indexes.ledger.movements, bankIndex, state.claimed);

  // Saturation first, so the guard below sees every mark of this rule.
  const saturatedBank = [...bankResults.values()].filter((r) => r.total > ctx.cap);
  const saturatedLedger = [...ledgerResults.values()].filter((r) => r.total > ctx.cap);
  for (const r of [...saturatedBank, ...saturatedLedger]) state.saturated.add(r.probe.movement.movementId);
  if (rule !== "R4_AMOUNT_DIFFERENCE") {
    markSaturationCandidates(saturatedBank, ledgerIndex, ctx.tolerance, state.saturationCandidates);
    markSaturationCandidates(saturatedLedger, bankIndex, ctx.tolerance, state.saturationCandidates);
  }

  // Ambiguity: one Anomaly per movement with ≥ 2 candidates, one Pending_Review Match per recorded pair.
  // A pair recorded by both of its movements is built once: its Match ID depends only on the rule and
  // the two Movement_IDs, so a second copy would be identical and dropped by `addMatch` anyway.
  const created: Match[] = [];
  const pairs = new Set<string>();
  for (const result of [...bankResults.values(), ...ledgerResults.values()]) {
    if (result.total < 2) continue;
    const anomaly = ambiguousAnomaly(rule, result);
    state.anomalies.set(anomaly.anomalyId, anomaly);
    for (const id of anomaly.movementIds) state.ambiguous.add(id);
    for (const candidate of result.recorded) {
      const [bank, ledger] = orient(result.probe, candidate);
      const pair = `${bank.movement.movementId}\u0000${ledger.movement.movementId}`;
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      created.push(makeMatch(rule, bank, ledger, "Pending_Review"));
    }
  }

  // Reciprocal-unique pairs.
  const flags: ReviewFlags = {
    potentialDuplicateIds: prepass.potentialDuplicateIds,
    referenceCollisionIds: prepass.referenceCollisionIds,
    ambiguousMovementIds: state.ambiguous,
    saturatedMovementIds: state.saturated,
    saturationCandidateIds: state.saturationCandidates,
  };
  for (const result of bankResults.values()) {
    if (result.total !== 1) continue;
    const [ledger] = result.recorded;
    if (ledger === undefined) continue;
    const back = ledgerResults.get(ledger.movement.movementId);
    if (back?.total !== 1 || back.recorded[0]?.movement.movementId !== result.probe.movement.movementId) continue;
    const status = autoReconcileAllowed(rule, result.probe, ledger, ctx.config, flags)
      ? "Auto_Reconciled"
      : "Pending_Review";
    created.push(makeMatch(rule, result.probe, ledger, status));
  }

  for (const match of created) {
    addMatch(state, match);
    state.claimed.add(match.bankMovementId);
    state.claimed.add(match.ledgerMovementId);
  }
}

/**
 * Applies the enabled rules R1 → R4 to the Run_Scope described by `indexes`.
 * `config` must already be validated (`validateRuleConfig`); `prepass` is the
 * output of `detectPrepassAnomalies` over the same indexes. Pure and
 * deterministic; classification, Movement_Status and summaries are computed by
 * the caller.
 */
export function applyRules(indexes: CandidateIndexes, prepass: PrepassResult, config: RuleConfig): RulesOutcome {
  const state: MutableState = {
    matches: new Map(),
    anomalies: new Map(),
    claimed: new Set(),
    ambiguous: new Set(),
    saturated: new Set(),
    saturationCandidates: new Set(),
  };
  const enabled = new Set<RuleId>(config.enabledRules);
  const cap = effectiveCap(config.maxCandidatesPerMovement);
  for (const id of RULE_IDS) {
    if (!enabled.has(id)) continue;
    runRule({ rule: RULE_SPECS[id], config, tolerance: ruleTolerance(id, config), cap }, indexes, prepass, state);
  }
  return Object.freeze({
    matches: Object.freeze(byKey(state.matches.values(), (m) => m.matchId)),
    anomalies: Object.freeze(byKey(state.anomalies.values(), (a) => a.anomalyId)),
    claimedMovementIds: state.claimed,
    ambiguousMovementIds: state.ambiguous,
    saturatedMovementIds: state.saturated,
    saturationCandidateIds: state.saturationCandidates,
  });
}
