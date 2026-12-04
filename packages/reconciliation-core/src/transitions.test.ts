import { describe, expect, it } from "vitest";
import {
  ReconciliationResultSchema,
  encodeContract,
  validate,
  type Direction,
  type Match,
  type MatchStatus,
  type Movement,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { createDefaultRuleConfig } from "./config.js";
import { reconcile } from "./reconcile.js";
import { applyDecision, type RunMovements, type TransitionDecisionKind } from "./transitions.js";

function mv(id: string, minor: bigint, date: string, ref = ""): Movement {
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  return {
    movementId: id,
    accountScopeId: "DEMO-ACC-001",
    date,
    signedAmount: { minorUnits: minor, currency: "COP", scale: 2 },
    direction,
    originalAmountText: minor.toString(),
    originalReference: ref,
    normalizedReference: ref,
    description: `Synthetic ${id}`,
    originalValues: { amount: minor.toString() },
    sourceRowNumber: 2,
  };
}

/*
 * Scenario:
 *  - B1/B2 × L1/L2: four mutually compatible R3 pairs (same amount, dates within
 *    tolerance, no reference) → Ambiguous_Match and four Pending_Review Matches.
 *  - B3/L3: R1_EXACT → Auto_Reconciled.
 *  - B4/L4: R4_AMOUNT_DIFFERENCE (difference 1,000 minor units) → Pending_Review.
 */
const MOVEMENTS: RunMovements = {
  bank: [
    mv("B1", 100_000n, "2026-03-10"),
    mv("B2", 100_000n, "2026-03-11"),
    mv("B3", 250_000n, "2026-03-10", "INV003"),
    mv("B4", 1_000_000n, "2026-03-10", "INV004"),
  ],
  ledger: [
    mv("L1", 100_000n, "2026-03-10"),
    mv("L2", 100_000n, "2026-03-11"),
    mv("L3", 250_000n, "2026-03-10", "INV003"),
    mv("L4", 999_000n, "2026-03-10", "INV004"),
  ],
};

function baseResult(): ReconciliationResult {
  const result = reconcile(MOVEMENTS.bank, MOVEMENTS.ledger, createDefaultRuleConfig());
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function matchOf(result: ReconciliationResult, bank: string, ledger: string): Match {
  const match = result.matches.find((m) => m.bankMovementId === bank && m.ledgerMovementId === ledger);
  if (match === undefined) throw new Error(`no match ${bank}/${ledger}`);
  return match;
}

function decide(result: ReconciliationResult, kind: TransitionDecisionKind, matchId: string): ReconciliationResult {
  const outcome = applyDecision(result, { kind, matchId }, MOVEMENTS);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.value.result;
}

function snapshot(result: ReconciliationResult): string {
  const encoded = encodeContract(ReconciliationResultSchema, result);
  if (!encoded.ok) throw new Error(JSON.stringify(encoded.issues));
  return JSON.stringify(encoded.value);
}

function expectContractValid(result: ReconciliationResult): void {
  const decoded = validate(ReconciliationResultSchema, JSON.parse(snapshot(result)));
  expect(decoded.ok).toBe(true);
}

/** A copy of `result` where one Match has the given status (for transition-table tests). */
function withMatchStatus(result: ReconciliationResult, matchId: string, status: MatchStatus): ReconciliationResult {
  return { ...result, matches: result.matches.map((m) => (m.matchId === matchId ? { ...m, status } : m)) };
}

describe("applyDecision scenario", () => {
  it("starts from the expected engine result", () => {
    const result = baseResult();
    expect(matchOf(result, "B3", "L3").status).toBe("Auto_Reconciled");
    expect(matchOf(result, "B4", "L4").status).toBe("Pending_Review");
    for (const [b, l] of [["B1", "L1"], ["B1", "L2"], ["B2", "L1"], ["B2", "L2"]] as const) {
      expect(matchOf(result, b, l).status).toBe("Pending_Review");
    }
  });
});

describe("applyDecision allowed transitions", () => {
  it("approve: Pending_Review → Manually_Reconciled and supersedes every Pending sibling", () => {
    const result = baseResult();
    const approved = matchOf(result, "B1", "L1");
    const outcome = applyDecision(result, { kind: "approve", matchId: approved.matchId }, MOVEMENTS);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const next = outcome.value.result;

    expect(matchOf(next, "B1", "L1").status).toBe("Manually_Reconciled");
    expect(matchOf(next, "B1", "L1").supersededBy).toBeUndefined();
    for (const [b, l] of [["B1", "L2"], ["B2", "L1"]] as const) {
      expect(matchOf(next, b, l).status).toBe("Superseded");
      expect(matchOf(next, b, l).supersededBy).toBe(approved.matchId);
    }
    // B2/L2 shares no movement with B1/L1.
    expect(matchOf(next, "B2", "L2").status).toBe("Pending_Review");

    expect(next.movementStatus).toMatchObject({ B1: "Manually_Reconciled", L1: "Manually_Reconciled", B2: "Pending_Review", L2: "Pending_Review" });
    expect(outcome.value.transitions.map((t) => t.cause).sort()).toEqual(["decision", "supersede", "supersede"]);
    const decisionTransition = outcome.value.transitions.find((t) => t.cause === "decision");
    expect(decisionTransition).toEqual({ matchId: approved.matchId, from: "Pending_Review", to: "Manually_Reconciled", cause: "decision" });
    expectContractValid(next);
  });

  it("approve with non-zero Amount_Difference keeps amounts and creates no movement", () => {
    const result = baseResult();
    const r4 = matchOf(result, "B4", "L4");
    const next = decide(result, "approve", r4.matchId);
    const after = matchOf(next, "B4", "L4");
    expect(after.status).toBe("Manually_Reconciled");
    expect(after.evidence).toEqual(r4.evidence);
    expect(after.evidence.amountDifference?.minorUnits).toBe(1_000n);
    expect(Object.keys(next.movementStatus)).toEqual(Object.keys(result.movementStatus));
    expect(next.anomalies).toEqual(result.anomalies);
    // Bank and ledger totals are unchanged; only reconciled/pending move.
    expect(next.summaryByCurrency.COP?.bankTotal).toEqual(result.summaryByCurrency.COP?.bankTotal);
    expect(next.summaryByCurrency.COP?.ledgerTotal).toEqual(result.summaryByCurrency.COP?.ledgerTotal);
  });

  it("reject: Pending_Review → Rejected without touching other Matches", () => {
    const result = baseResult();
    const target = matchOf(result, "B1", "L1");
    const outcome = applyDecision(result, { kind: "reject", matchId: target.matchId }, MOVEMENTS);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(matchOf(outcome.value.result, "B1", "L1").status).toBe("Rejected");
    expect(outcome.value.transitions).toHaveLength(1);
    for (const m of outcome.value.result.matches) {
      if (m.matchId !== target.matchId) expect(m).toBe(result.matches.find((x) => x.matchId === m.matchId));
    }
  });

  it("reverse: Auto_Reconciled → Reversed keeps Match and Evidence and frees the movements", () => {
    const result = baseResult();
    const auto = matchOf(result, "B3", "L3");
    const next = decide(result, "reverse", auto.matchId);
    const after = matchOf(next, "B3", "L3");
    expect(after.status).toBe("Reversed");
    expect(after.evidence).toBe(auto.evidence);
    expect(next.matches).toHaveLength(result.matches.length);
    expect(next.movementStatus.B3).toBe("Unmatched");
    expect(next.movementStatus.L3).toBe("Unmatched");
    expect(next.summaryByCurrency.COP?.reconciledAmount.minorUnits).toBe(0n);
    expectContractValid(next);
  });

  it("reverse: Manually_Reconciled → Reversed restores the Matches it superseded", () => {
    const result = baseResult();
    const approved = matchOf(result, "B1", "L1");
    const afterApprove = decide(result, "approve", approved.matchId);
    const outcome = applyDecision(afterApprove, { kind: "reverse", matchId: approved.matchId }, MOVEMENTS);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const next = outcome.value.result;
    expect(matchOf(next, "B1", "L1").status).toBe("Reversed");
    for (const [b, l] of [["B1", "L2"], ["B2", "L1"]] as const) {
      expect(matchOf(next, b, l).status).toBe("Pending_Review");
      expect(matchOf(next, b, l).supersededBy).toBeUndefined();
    }
    expect(next.movementStatus).toMatchObject({ B1: "Pending_Review", L1: "Pending_Review" });
    expect(outcome.value.transitions.map((t) => t.cause).sort()).toEqual(["decision", "restore", "restore"]);
    expectContractValid(next);
  });

  it("reverse keeps a superseded Match Superseded while another reconciled Match holds its movement", () => {
    let result = baseResult();
    const first = matchOf(result, "B1", "L1");
    const second = matchOf(result, "B2", "L2");
    result = decide(result, "approve", first.matchId);
    result = decide(result, "approve", second.matchId);
    const next = decide(result, "reverse", first.matchId);
    // B1/L2 is blocked by B2/L2 (L2), B2/L1 by B2/L2 (B2).
    for (const [b, l] of [["B1", "L2"], ["B2", "L1"]] as const) {
      expect(matchOf(next, b, l).status).toBe("Superseded");
      expect(matchOf(next, b, l).supersededBy).toBe(first.matchId);
    }
    expect(next.movementStatus).toMatchObject({ B1: "Unmatched", L1: "Unmatched", B2: "Manually_Reconciled", L2: "Manually_Reconciled" });
  });
});

describe("applyDecision errors leave state unchanged", () => {
  const ALL_STATUSES: readonly MatchStatus[] = [
    "Auto_Reconciled",
    "Pending_Review",
    "Manually_Reconciled",
    "Rejected",
    "Superseded",
    "Reversed",
  ];
  const ALLOWED: Readonly<Record<TransitionDecisionKind, readonly MatchStatus[]>> = {
    approve: ["Pending_Review"],
    reject: ["Pending_Review"],
    reverse: ["Auto_Reconciled", "Manually_Reconciled"],
  };
  const cases = (["approve", "reject", "reverse"] as const).flatMap((kind) =>
    ALL_STATUSES.filter((s) => !ALLOWED[kind].includes(s)).map((status) => ({ kind, status })),
  );

  it.each(cases)("$kind on $status → INVALID_TRANSITION", ({ kind, status }) => {
    const base = baseResult();
    // B4/L4 shares no movement with any other Match, so only the transition table applies.
    const input = withMatchStatus(base, matchOf(base, "B4", "L4").matchId, status);
    const before = snapshot(input);
    const outcome = applyDecision(input, { kind, matchId: matchOf(input, "B4", "L4").matchId }, MOVEMENTS);
    expect(outcome).toEqual({ ok: false, error: "INVALID_TRANSITION" });
    expect(snapshot(input)).toBe(before);
  });

  it("rejects the P1 pair kind and unknown kinds with INVALID_TRANSITION", () => {
    const result = baseResult();
    const matchId = matchOf(result, "B4", "L4").matchId;
    for (const kind of ["pair", "delete"]) {
      const outcome = applyDecision(result, { kind: kind as TransitionDecisionKind, matchId }, MOVEMENTS);
      expect(outcome).toEqual({ ok: false, error: "INVALID_TRANSITION" });
    }
  });

  it("returns MATCH_NOT_FOUND for an unknown Match ID", () => {
    const result = baseResult();
    const before = snapshot(result);
    expect(applyDecision(result, { kind: "approve", matchId: "MCH-missing" }, MOVEMENTS)).toEqual({
      ok: false,
      error: "MATCH_NOT_FOUND",
    });
    expect(snapshot(result)).toBe(before);
  });

  it("returns MOVEMENT_ALREADY_RECONCILED when a movement is in another reconciled Match", () => {
    const base = baseResult();
    const approvedId = matchOf(base, "B1", "L1").matchId;
    // B1/L1 reconciled while its sibling B1/L2 is still Pending_Review (not superseded).
    const input = withMatchStatus(base, approvedId, "Auto_Reconciled");
    const before = snapshot(input);
    const outcome = applyDecision(input, { kind: "approve", matchId: matchOf(input, "B1", "L2").matchId }, MOVEMENTS);
    expect(outcome).toEqual({ ok: false, error: "MOVEMENT_ALREADY_RECONCILED" });
    expect(snapshot(input)).toBe(before);
  });

  it("returns MOVEMENTS_MISMATCH when the movements do not belong to the result", () => {
    const result = baseResult();
    const matchId = matchOf(result, "B4", "L4").matchId;
    const missing = { bank: MOVEMENTS.bank.slice(1), ledger: MOVEMENTS.ledger };
    expect(applyDecision(result, { kind: "approve", matchId }, missing)).toEqual({ ok: false, error: "MOVEMENTS_MISMATCH" });
    const swapped = { bank: MOVEMENTS.ledger, ledger: MOVEMENTS.bank };
    expect(applyDecision(result, { kind: "approve", matchId }, swapped)).toEqual({ ok: false, error: "MOVEMENTS_MISMATCH" });
  });
});

describe("applyDecision purity", () => {
  it("does not mutate the input and is deterministic", () => {
    const result = baseResult();
    const before = snapshot(result);
    const matchId = matchOf(result, "B1", "L1").matchId;
    const first = applyDecision(result, { kind: "approve", matchId }, MOVEMENTS);
    const second = applyDecision(result, { kind: "approve", matchId }, MOVEMENTS);
    expect(snapshot(result)).toBe(before);
    expect(first).toEqual(second);
    if (!first.ok) return;
    const ids = first.value.result.matches.map((m) => m.matchId);
    expect(ids).toEqual([...ids].sort());
  });

  it("recomputes the summary from Movement_Status", () => {
    const result = baseResult();
    const before = result.summaryByCurrency.COP;
    const next = decide(result, "approve", matchOf(result, "B4", "L4").matchId);
    const after = next.summaryByCurrency.COP;
    expect(after?.reconciledAmount.minorUnits).toBe((before?.reconciledAmount.minorUnits ?? 0n) + 1_000_000n);
    expect(after?.pendingAmount.minorUnits).toBe((before?.pendingAmount.minorUnits ?? 0n) - 1_000_000n);
    expect(after?.reconciliationRate).toBe("50.0");
    expect(before?.reconciliationRate).toBe("25.0");
  });
});
