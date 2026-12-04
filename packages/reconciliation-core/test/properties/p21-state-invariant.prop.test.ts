/**
 * Feature: fiscalbridge-ai, Property 21: State invariant under decision sequences
 *
 * For all generated sequences of approve, reject and reverse decisions on a
 * Reconciliation_Result, the no-reuse and totals consistency properties of
 * Requirement 7 hold after every decision.
 *
 * After every step the test also checks, with oracles independent of
 * `applyDecision`:
 *  - the outcome (success or error code) is the one Req 8.2–8.4 and 9.7 predict,
 *    and an error leaves the result unchanged (Req 8.3, 8.4, 9.7);
 *  - every Match_Status change is one of the transitions of Req 8.2, the
 *    reported transitions equal the observed changes, and the new statuses are
 *    exactly those of Req 8.5 (supersede) and 8.9 (restore);
 *  - Matches are never deleted or added; Evidence, Anomalies, versions and
 *    amounts never change (Req 8.8, 9.3);
 *  - Movement_Status equals an independent derivation from the Matches
 *    (Req 6.11, 8.6) and the summary equals `computeSummary` over that
 *    derivation, with status totals summing to each side's total (Req 7.8);
 *  - `supersededBy` is present exactly on Superseded Matches and points to an
 *    existing Manually_Reconciled or Reversed Match;
 *  - the engine inputs and every earlier result are never mutated.
 *
 * **Validates: Requirements 8.7**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MOVEMENT_STATUSES,
  type Match,
  type MatchStatus,
  type MovementStatus,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import {
  applyDecision,
  computeSummary,
  reconcile,
  type TransitionDecision,
  type TransitionDecisionKind,
  type TransitionErrorCode,
} from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

// ---------------------------------------------------------------- generators

type PickMode = "targeted" | "any" | "unknown";

/**
 * One decision of a sequence. The Match is chosen against the result current
 * at that step: `targeted` picks a Match whose status admits the decision kind
 * (falling back to any Match), `any` picks any Match, `unknown` uses an ID that
 * is not in the result.
 */
interface Step {
  readonly kind: TransitionDecisionKind;
  readonly pick: number;
  readonly mode: PickMode;
}

const stepArb: fc.Arbitrary<Step> = fc.record({
  kind: fc.constantFrom<TransitionDecisionKind>("approve", "reject", "reverse"),
  pick: fc.nat({ max: 10_000 }),
  mode: fc.oneof(
    { arbitrary: fc.constant<PickMode>("targeted"), weight: 6 },
    { arbitrary: fc.constant<PickMode>("any"), weight: 3 },
    { arbitrary: fc.constant<PickMode>("unknown"), weight: 1 },
  ),
});

const scenarioArb = fc.record({
  input: fc.oneof(engineInputArb(), engineInputArb({ zeroAmounts: true })),
  steps: fc.array(stepArb, { minLength: 1, maxLength: 20 }),
});

// ---------------------------------------------------------------- oracles

/** Source statuses per decision kind (Req 8.2). */
const SOURCES: Readonly<Record<TransitionDecisionKind, readonly MatchStatus[]>> = {
  approve: ["Pending_Review"],
  reject: ["Pending_Review"],
  reverse: ["Auto_Reconciled", "Manually_Reconciled"],
};

const TARGET: Readonly<Record<TransitionDecisionKind, MatchStatus>> = {
  approve: "Manually_Reconciled",
  reject: "Rejected",
  reverse: "Reversed",
};

/** The only Match_Status transitions of Req 8.2, as `from>to`. */
const ALLOWED_TRANSITIONS: ReadonlySet<string> = new Set([
  "Pending_Review>Manually_Reconciled",
  "Pending_Review>Rejected",
  "Auto_Reconciled>Reversed",
  "Manually_Reconciled>Reversed",
  "Pending_Review>Superseded",
  "Superseded>Pending_Review",
]);

function isReconciled(status: MatchStatus): boolean {
  return status === "Auto_Reconciled" || status === "Manually_Reconciled";
}

function shares(a: Match, b: Match): boolean {
  return a.bankMovementId === b.bankMovementId || a.ledgerMovementId === b.ledgerMovementId;
}

function chooseMatchId(result: ReconciliationResult, step: Step): string {
  const unknownId = `MATCH-UNKNOWN-${String(step.pick)}`;
  if (step.mode === "unknown" || result.matches.length === 0) return unknownId;
  const admissible = result.matches.filter((m) => SOURCES[step.kind].includes(m.status));
  const pool = step.mode === "targeted" && admissible.length > 0 ? admissible : result.matches;
  const chosen = pool[step.pick % pool.length];
  return chosen === undefined ? unknownId : chosen.matchId;
}

/** Error code predicted by Req 8.2–8.4 and 9.7, or `null` for success. */
function expectedError(result: ReconciliationResult, decision: TransitionDecision): TransitionErrorCode | null {
  const target = result.matches.find((m) => m.matchId === decision.matchId);
  if (target === undefined) return "MATCH_NOT_FOUND";
  if (!SOURCES[decision.kind].includes(target.status)) return "INVALID_TRANSITION";
  if (
    decision.kind === "approve" &&
    result.matches.some((m) => m.matchId !== target.matchId && isReconciled(m.status) && shares(m, target))
  ) {
    return "MOVEMENT_ALREADY_RECONCILED";
  }
  return null;
}

interface ExpectedMatchState {
  readonly status: MatchStatus;
  readonly supersededBy: string | undefined;
}

/** Status and `supersededBy` of every Match after a successful decision (Req 8.2, 8.5, 8.9). */
function expectedStates(result: ReconciliationResult, decision: TransitionDecision): Map<string, ExpectedMatchState> {
  const next = new Map<string, ExpectedMatchState>();
  for (const m of result.matches) next.set(m.matchId, { status: m.status, supersededBy: m.supersededBy });
  const target = result.matches.find((m) => m.matchId === decision.matchId);
  if (target === undefined) return next;
  next.set(target.matchId, { status: TARGET[decision.kind], supersededBy: undefined });

  if (decision.kind === "approve") {
    for (const m of result.matches) {
      if (m.matchId !== target.matchId && m.status === "Pending_Review" && shares(m, target)) {
        next.set(m.matchId, { status: "Superseded", supersededBy: target.matchId });
      }
    }
  } else if (decision.kind === "reverse") {
    const held = new Set<string>();
    for (const m of result.matches) {
      if (m.matchId !== target.matchId && isReconciled(m.status)) {
        held.add(m.bankMovementId);
        held.add(m.ledgerMovementId);
      }
    }
    for (const m of result.matches) {
      if (
        m.status === "Superseded" &&
        m.supersededBy === target.matchId &&
        !held.has(m.bankMovementId) &&
        !held.has(m.ledgerMovementId)
      ) {
        next.set(m.matchId, { status: "Pending_Review", supersededBy: undefined });
      }
    }
  }
  return next;
}

/** Independent Movement_Status derivation (Req 6.11). */
function oracleMovementStatus(input: EngineInput, matches: readonly Match[]): Record<string, MovementStatus> {
  const statuses = new Map<string, Set<MatchStatus>>();
  for (const m of matches) {
    for (const id of [m.bankMovementId, m.ledgerMovementId]) {
      const set = statuses.get(id) ?? new Set<MatchStatus>();
      set.add(m.status);
      statuses.set(id, set);
    }
  }
  const out: Record<string, MovementStatus> = {};
  for (const movement of [...input.bank, ...input.ledger]) {
    const set = statuses.get(movement.movementId) ?? new Set<MatchStatus>();
    out[movement.movementId] = set.has("Auto_Reconciled")
      ? "Auto_Reconciled"
      : set.has("Manually_Reconciled")
        ? "Manually_Reconciled"
        : set.has("Pending_Review")
          ? "Pending_Review"
          : "Unmatched";
  }
  return out;
}

/** Movement_IDs in more than one Auto_Reconciled or Manually_Reconciled Match (Req 7.1). */
function reusedMovements(result: ReconciliationResult): Record<string, string[]> {
  const byMovement = new Map<string, string[]>();
  for (const m of result.matches) {
    if (!isReconciled(m.status)) continue;
    for (const id of [m.bankMovementId, m.ledgerMovementId]) {
      byMovement.set(id, [...(byMovement.get(id) ?? []), m.matchId]);
    }
  }
  return Object.fromEntries([...byMovement].filter(([, ids]) => ids.length > 1));
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** The Match without its mutable fields (status, supersededBy). */
function immutablePart(m: Match): Omit<Match, "status" | "supersededBy"> {
  return {
    matchId: m.matchId,
    ruleId: m.ruleId,
    bankMovementId: m.bankMovementId,
    ledgerMovementId: m.ledgerMovementId,
    evidence: m.evidence,
    confidenceLevel: m.confidenceLevel,
  };
}

// ---------------------------------------------------------------- invariants

/** Invariants that hold for every result in a sequence, including the engine output. */
function checkStateInvariant(input: EngineInput, result: ReconciliationResult, label: string): void {
  // No reuse (Req 7.1).
  expect(reusedMovements(result), `${label}: movements in two reconciled Matches`).toEqual({});

  // Movement_Status is the derivation of the Matches (Req 6.11, 8.6).
  expect(result.movementStatus, `${label}: Movement_Status`).toEqual(oracleMovementStatus(input, result.matches));

  // Summary is recomputed from that Movement_Status (Req 7.8, 11.2, 11.3).
  const summary = computeSummary(input.bank, input.ledger, result.movementStatus, result.anomalies);
  expect(summary.ok, `${label}: computeSummary`).toBe(true);
  if (summary.ok) expect(result.summaryByCurrency, `${label}: summary`).toEqual(summary.value);

  // Totals consistency (Req 7.8): per side and currency, status totals equal
  // absolute sums of the movements with that status and add up to the side total.
  for (const [side, movements] of [
    ["bank", input.bank],
    ["ledger", input.ledger],
  ] as const) {
    const expected = new Map<string, { total: bigint; byStatus: Map<MovementStatus, bigint> }>();
    for (const mv of movements) {
      const currency = mv.signedAmount.currency;
      const entry = expected.get(currency) ?? { total: 0n, byStatus: new Map<MovementStatus, bigint>() };
      const status = result.movementStatus[mv.movementId] ?? "Unmatched";
      const amount = absolute(mv.signedAmount.minorUnits);
      entry.total += amount;
      entry.byStatus.set(status, (entry.byStatus.get(status) ?? 0n) + amount);
      expected.set(currency, entry);
    }
    for (const [currency, entry] of expected) {
      const currencySummary = result.summaryByCurrency[currency];
      expect(currencySummary, `${label}: summary for ${currency}`).toBeDefined();
      if (currencySummary === undefined) continue;
      const byStatus = side === "bank" ? currencySummary.bankByStatus : currencySummary.ledgerByStatus;
      const sideTotal = side === "bank" ? currencySummary.bankTotal : currencySummary.ledgerTotal;
      let sum = 0n;
      for (const status of MOVEMENT_STATUSES) {
        const total = byStatus[status].total.minorUnits;
        expect(total, `${label}: ${currency} ${side} ${status} total`).toBe(entry.byStatus.get(status) ?? 0n);
        sum += total;
      }
      expect(sum, `${label}: ${currency} ${side} status totals sum`).toBe(entry.total);
      expect(sideTotal.minorUnits, `${label}: ${currency} ${side} total`).toBe(entry.total);
    }
  }

  // supersededBy is present exactly on Superseded Matches and points to an
  // existing Match that is Manually_Reconciled or was reversed afterwards.
  const byId = new Map(result.matches.map((m) => [m.matchId, m]));
  for (const m of result.matches) {
    if (m.status === "Superseded") {
      expect(m.supersededBy, `${label}: ${m.matchId} supersededBy`).toBeDefined();
      const superseding = m.supersededBy === undefined ? undefined : byId.get(m.supersededBy);
      expect(superseding, `${label}: ${m.matchId} supersededBy exists`).toBeDefined();
      if (superseding !== undefined) {
        expect(["Manually_Reconciled", "Reversed"], `${label}: ${m.matchId} superseding status`).toContain(
          superseding.status,
        );
      }
    } else {
      expect(m.supersededBy, `${label}: ${m.matchId} (${m.status}) has no supersededBy`).toBeUndefined();
    }
  }
}

// ---------------------------------------------------------------- property

/**
 * Structural deep copy of plain JSON-like data (objects, arrays, primitives,
 * bigint) used as snapshots for the no-mutation checks. Local because the core
 * test project carries no Node or DOM typings for `structuredClone`.
 */
function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((element: unknown) => deepClone(element)) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(value)) copy[key] = deepClone(property);
    return copy as T;
  }
  return value;
}

/** Non-vacuity counters across all runs. */
const coverage = { success: 0, errors: 0, supersede: 0, restore: 0, reverse: 0 };

function runScenario({ input, steps }: { input: EngineInput; steps: readonly Step[] }): void {
  const inputSnapshot = deepClone({ bank: input.bank, ledger: input.ledger, config: input.config });
  const outcome = reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
  expect(outcome.ok, outcome.ok ? "" : `reconcile returned ${outcome.error}`).toBe(true);
  if (!outcome.ok) return;

  const initial = outcome.value;
  const initialSnapshot = deepClone(initial);
  const initialMatchIds = initial.matches.map((m) => m.matchId).sort();
  const initialImmutable = new Map(initial.matches.map((m) => [m.matchId, immutablePart(m)]));
  checkStateInvariant(input, initial, "engine output");

  const movements = { bank: input.bank, ledger: input.ledger };
  const history: { result: ReconciliationResult; snapshot: ReconciliationResult }[] = [
    { result: initial, snapshot: initialSnapshot },
  ];
  let current = initial;

  steps.forEach((step, index) => {
    const decision: TransitionDecision = { kind: step.kind, matchId: chooseMatchId(current, step) };
    const label = `step ${String(index + 1)} ${decision.kind} ${decision.matchId}`;
    const before = deepClone(current);
    const predicted = expectedError(current, decision);
    const applied = applyDecision(current, decision, movements);

    if (!applied.ok) {
      coverage.errors += 1;
      expect(applied.error, `${label}: error code`).toBe(predicted);
      expect(current, `${label}: error leaves the result unchanged`).toEqual(before);
      return;
    }
    expect(predicted, `${label}: predicted outcome`).toBeNull();
    coverage.success += 1;
    const next = applied.value.result;

    // The previous result is not mutated.
    expect(current, `${label}: previous result unchanged`).toEqual(before);

    // Matches are never deleted or added; immutable fields stay equal.
    expect(next.matches.map((m) => m.matchId).sort(), `${label}: Match IDs`).toEqual(initialMatchIds);
    for (const m of next.matches) {
      expect(immutablePart(m), `${label}: ${m.matchId} immutable fields`).toEqual(initialImmutable.get(m.matchId));
    }

    // Anomalies, versions and movement keys never change.
    expect(next.anomalies, `${label}: anomalies`).toEqual(initial.anomalies);
    expect(next.contractVersion).toBe(initial.contractVersion);
    expect(next.engineVersion).toBe(initial.engineVersion);
    expect(next.ruleConfigVersion).toBe(initial.ruleConfigVersion);
    expect(Object.keys(next.movementStatus).sort()).toEqual(Object.keys(initial.movementStatus).sort());
    for (const [currency, s] of Object.entries(next.summaryByCurrency)) {
      const first = initial.summaryByCurrency[currency];
      expect(first, `${label}: ${currency} summary present initially`).toBeDefined();
      expect(s.bankTotal, `${label}: ${currency} bank total unchanged`).toEqual(first?.bankTotal);
      expect(s.ledgerTotal, `${label}: ${currency} ledger total unchanged`).toEqual(first?.ledgerTotal);
    }

    // Every status change is allowed (Req 8.2) and matches the Req 8.5 / 8.9 oracle.
    const prevById = new Map(current.matches.map((m) => [m.matchId, m]));
    const expectedNext = expectedStates(current, decision);
    const observed: { matchId: string; from: MatchStatus; to: MatchStatus }[] = [];
    for (const m of next.matches) {
      const prev = prevById.get(m.matchId);
      if (prev === undefined) continue;
      if (prev.status !== m.status) {
        expect(ALLOWED_TRANSITIONS, `${label}: ${m.matchId} ${prev.status} → ${m.status}`).toContain(
          `${prev.status}>${m.status}`,
        );
        observed.push({ matchId: m.matchId, from: prev.status, to: m.status });
      }
      expect(
        { status: m.status, supersededBy: m.supersededBy },
        `${label}: ${m.matchId} expected state`,
      ).toEqual(expectedNext.get(m.matchId));
    }
    expect(observed.find((t) => t.matchId === decision.matchId)?.to, `${label}: decided Match`).toBe(
      TARGET[decision.kind],
    );
    expect(
      applied.value.transitions.map(({ matchId, from, to }) => ({ matchId, from, to })),
      `${label}: reported transitions`,
    ).toEqual(observed);
    expect(applied.value.transitions.filter((t) => t.cause === "decision").map((t) => t.matchId)).toEqual([
      decision.matchId,
    ]);
    coverage.supersede += applied.value.transitions.filter((t) => t.cause === "supersede").length;
    coverage.restore += applied.value.transitions.filter((t) => t.cause === "restore").length;
    if (decision.kind === "reverse") coverage.reverse += 1;

    // No reuse and totals consistency after the decision (Req 8.7).
    checkStateInvariant(input, next, label);

    history.push({ result: next, snapshot: deepClone(next) });
    current = next;
  });

  // No earlier result and no engine input was mutated by later decisions.
  for (const [i, { result, snapshot }] of history.entries()) {
    expect(result, `result ${String(i)} unchanged at the end`).toEqual(snapshot);
  }
  expect({ bank: input.bank, ledger: input.ledger, config: input.config }, "engine inputs unchanged").toEqual(
    inputSnapshot,
  );
}

describe("Feature: fiscalbridge-ai, Property 21: State invariant under decision sequences", () => {
  it("no reuse and totals consistency hold after every approve, reject and reverse decision", () => {
    fc.assert(fc.property(scenarioArb, runScenario), fcConfig);

    // The generated sequences exercise successes, errors, supersede and restore.
    expect(coverage.success, "successful decisions").toBeGreaterThan(0);
    expect(coverage.errors, "rejected decisions").toBeGreaterThan(0);
    expect(coverage.reverse, "reversals").toBeGreaterThan(0);
    expect(coverage.supersede, "supersede transitions").toBeGreaterThan(0);
    expect(coverage.restore, "restore transitions").toBeGreaterThan(0);
  });
});
