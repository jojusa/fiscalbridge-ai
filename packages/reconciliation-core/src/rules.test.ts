import { describe, expect, it } from "vitest";
import {
  AnomalySchema,
  DEFAULT_CURRENCY_TABLE,
  MatchSchema,
  encodeContract,
  validate,
  type Anomaly,
  type Direction,
  type Match,
  type Movement,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import { createDefaultRuleConfig, validateRuleConfig } from "./config.js";
import { anomalyId, matchId } from "./ids.js";
import { buildCandidateIndexes, type IndexedMovement } from "./indexes.js";
import { detectPrepassAnomalies, type PrepassResult } from "./prepass.js";
import { applyRules, autoReconcileAllowed, r4AmountAccepts, type ReviewFlags, type RulesOutcome } from "./rules.js";

interface MovementSpec {
  date?: string;
  minor?: bigint;
  currency?: string;
  scope?: string;
  ref?: string;
  originalRef?: string;
  description?: string;
  zeroFlag?: boolean;
}

function mv(id: string, spec: MovementSpec = {}): Movement {
  const minor = spec.minor ?? 100_000n;
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  const ref = spec.ref ?? "";
  return {
    movementId: id,
    accountScopeId: spec.scope ?? "DEMO-ACC-001",
    date: spec.date ?? "2026-03-10",
    signedAmount: { minorUnits: minor, currency: spec.currency ?? "COP", scale: spec.currency === "JPY" ? 0 : 2 },
    direction,
    originalAmountText: minor.toString(),
    originalReference: spec.originalRef ?? ref,
    normalizedReference: ref,
    description: spec.description ?? `Synthetic movement ${id}`,
    originalValues: {},
    sourceRowNumber: 2,
    ...(spec.zeroFlag === true ? { reviewFlags: ["AMOUNT_ZERO" as const] } : {}),
  };
}

const NO_FLAGS: PrepassResult = {
  anomalies: [],
  potentialDuplicateIds: new Set(),
  referenceCollisionIds: new Set(),
  currencyMismatchIds: new Set(),
};

function configWith(overrides: Partial<RuleConfig> = {}): RuleConfig {
  const config: RuleConfig = { ...createDefaultRuleConfig(), ...overrides };
  expect(validateRuleConfig(config, DEFAULT_CURRENCY_TABLE).ok).toBe(true);
  return config;
}

function run(
  bank: readonly Movement[],
  ledger: readonly Movement[],
  overrides: Partial<RuleConfig> = {},
  prepassOverride?: PrepassResult,
): RulesOutcome {
  const indexes = buildCandidateIndexes(bank, ledger);
  if (!indexes.ok) throw new Error(indexes.error);
  const config = configWith(overrides);
  const prepass = prepassOverride ?? detectPrepassAnomalies(indexes.value, config.maxCandidatesPerMovement);
  const outcome = applyRules(indexes.value, prepass, config);
  expectWellFormed(outcome);
  return outcome;
}

type Checked = { ok: true } | { ok: false; issues: unknown };

function expectJsonRoundTrip(encoded: ReturnType<typeof encodeContract>, check: (json: unknown) => Checked): void {
  expect(encoded.ok, JSON.stringify(encoded.ok ? "" : encoded.issues)).toBe(true);
  if (!encoded.ok) return;
  const checked = check(JSON.parse(JSON.stringify(encoded.value)));
  expect(checked.ok, JSON.stringify(checked.ok ? "" : checked.issues)).toBe(true);
}

function expectMatchValid(match: Match): void {
  expectJsonRoundTrip(encodeContract(MatchSchema, match), (json) => validate(MatchSchema, json));
}

function expectAnomalyValid(anomaly: Anomaly): void {
  expectJsonRoundTrip(encodeContract(AnomalySchema, anomaly), (json) => validate(AnomalySchema, json));
}

function expectWellFormed(outcome: RulesOutcome): void {
  const matchIds = outcome.matches.map((m) => m.matchId);
  expect(matchIds).toEqual([...matchIds].sort());
  expect(new Set(matchIds).size).toBe(matchIds.length);
  const anomalyIds = outcome.anomalies.map((a) => a.anomalyId);
  expect(anomalyIds).toEqual([...anomalyIds].sort());
  expect(new Set(anomalyIds).size).toBe(anomalyIds.length);
  const reconciled = new Set<string>();
  for (const match of outcome.matches) {
    expectMatchValid(match);
    expect(match.matchId).toBe(matchId(match.ruleId, [match.bankMovementId, match.ledgerMovementId]));
    if (match.ruleId === "R4_AMOUNT_DIFFERENCE") expect(match.status).toBe("Pending_Review");
    if (match.status === "Auto_Reconciled") {
      // No reuse (Property 10) and zero Amount_Difference for Auto_Reconciled.
      expect(reconciled.has(match.bankMovementId)).toBe(false);
      expect(reconciled.has(match.ledgerMovementId)).toBe(false);
      reconciled.add(match.bankMovementId);
      reconciled.add(match.ledgerMovementId);
      expect(match.evidence.amountDifference?.minorUnits).toBe(0n);
    }
  }
  for (const anomaly of outcome.anomalies) {
    expectAnomalyValid(anomaly);
    expect(anomaly.anomalyId).toBe(anomalyId(anomaly.type, anomaly.movementIds));
  }
}

function onlyMatch(outcome: RulesOutcome): Match {
  expect(outcome.matches).toHaveLength(1);
  const [match] = outcome.matches;
  if (match === undefined) throw new Error("no match");
  return match;
}

describe("R1_EXACT", () => {
  it("auto-reconciles a reciprocal-unique pair with equal amount, date and reference", () => {
    const outcome = run([mv("B-1", { ref: "INV1", originalRef: "INV-1" })], [mv("L-1", { ref: "INV1", originalRef: "inv 1" })]);
    const match = onlyMatch(outcome);
    expect(match).toMatchObject({ ruleId: "R1_EXACT", status: "Auto_Reconciled", confidenceLevel: "High" });
    expect(match.evidence).toMatchObject({ ruleId: "R1_EXACT", ruleVersion: 1, movementIds: ["B-1", "L-1"], dateDifferenceDays: 0 });
    expect(match.evidence.amountDifference).toEqual({ minorUnits: 0n, currency: "COP", scale: 2 });
    expect(match.evidence.comparedFields).toMatchObject({
      "bank.originalReference": "INV-1",
      "ledger.originalReference": "inv 1",
      "bank.normalizedReference": "INV1",
      referenceMatchKind: "Normalized",
    });
    expect(outcome.anomalies).toEqual([]);
  });

  it("keeps amounts above 2^53 Minor_Units exact", () => {
    const big = 2n ** 60n + 7n;
    const match = onlyMatch(run([mv("B-1", { ref: "BIG", minor: big })], [mv("L-1", { ref: "BIG", minor: big })]));
    expect(match.status).toBe("Auto_Reconciled");
    expect(match.evidence.comparedFields["bank.signedAmount.minorUnits"]).toBe(big.toString());
  });

  it("pairs nothing across currencies or Account_Scope_IDs", () => {
    expect(run([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1", scope: "DEMO-ACC-002" })]).matches).toEqual([]);
    expect(run([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1", currency: "USD" })]).matches).toEqual([]);
  });
});

describe("R2_REFERENCE", () => {
  it("auto-reconciles equal amount and reference within Date_Tolerance_Days with Medium confidence", () => {
    const match = onlyMatch(run([mv("B-1", { ref: "INV2", date: "2026-03-12" })], [mv("L-1", { ref: "INV2", date: "2026-03-09" })]));
    expect(match).toMatchObject({ ruleId: "R2_REFERENCE", status: "Auto_Reconciled", confidenceLevel: "Medium" });
    expect(match.evidence.dateDifferenceDays).toBe(3);
    expect(match.evidence.comparedFields["referenceMatchKind"]).toBe("Exact");
  });

  it("matches nothing beyond the tolerance", () => {
    expect(run([mv("B-1", { ref: "INV2", date: "2026-03-14" })], [mv("L-1", { ref: "INV2", date: "2026-03-10" })]).matches).toEqual([]);
  });
});

describe("R3_AMOUNT_DATE", () => {
  const bank = [mv("B-1", { ref: "AAA", date: "2026-03-11" })];
  const ledger = [mv("L-1", { ref: "BBB", date: "2026-03-10" })];

  it("proposes Pending_Review with Low confidence by default and records no Reference_Match_Kind", () => {
    const match = onlyMatch(run(bank, ledger));
    expect(match).toMatchObject({ ruleId: "R3_AMOUNT_DATE", status: "Pending_Review", confidenceLevel: "Low" });
    expect(match.evidence.comparedFields["referenceMatchKind"]).toBeUndefined();
  });

  it("auto-reconciles when the R3 auto-accept flag is true", () => {
    expect(onlyMatch(run(bank, ledger, { r3AutoAccept: true })).status).toBe("Auto_Reconciled");
  });

  it("runs only enabled rules", () => {
    const match = onlyMatch(run([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1" })], { enabledRules: ["R3_AMOUNT_DATE"] }));
    expect(match).toMatchObject({ ruleId: "R3_AMOUNT_DATE", status: "Pending_Review" });
    expect(run([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1" })], { enabledRules: [] }).matches).toEqual([]);
  });
});

describe("R4_AMOUNT_DIFFERENCE", () => {
  const bank = [mv("B-1", { ref: "INV9", minor: 100_000n })];
  const ledger = [mv("L-1", { ref: "INV9", minor: 100_100n, date: "2026-03-11" })];

  it("is always Pending_Review and adds an Amount_Difference Anomaly with the pair Evidence", () => {
    const outcome = run(bank, ledger);
    const match = onlyMatch(outcome);
    expect(match).toMatchObject({ ruleId: "R4_AMOUNT_DIFFERENCE", status: "Pending_Review", confidenceLevel: "Low" });
    expect(match.evidence.amountDifference).toEqual({ minorUnits: -100n, currency: "COP", scale: 2 });
    expect(match.evidence.dateDifferenceDays).toBe(-1);
    expect(outcome.anomalies).toHaveLength(1);
    expect(outcome.anomalies[0]).toMatchObject({ type: "Amount_Difference", movementIds: ["B-1", "L-1"], evidence: match.evidence });
  });

  it("proposes nothing above the limit or for a currency without a configured limit", () => {
    expect(run(bank, ledger, { amountDifferenceLimit: { COP: 99n } }).matches).toEqual([]);
    expect(run(bank, ledger, { amountDifferenceLimit: { COP: 100n } }).matches).toHaveLength(1);
    expect(run(bank, ledger, { amountDifferenceLimit: { USD: 500n } }).matches).toEqual([]);
  });

  it("applies the basis-point limit with integer arithmetic", () => {
    // |diff| × 10,000 = 1,000,000; 10 bps × 100,100 = 1,001,000; 9 bps × 100,100 = 900,900.
    expect(run(bank, ledger, { amountDifferenceLimitBps: { COP: 10 } }).matches).toHaveLength(1);
    expect(run(bank, ledger, { amountDifferenceLimitBps: { COP: 9 } }).matches).toEqual([]);
    const b = bank[0];
    const l = ledger[0];
    if (b === undefined || l === undefined) throw new Error("fixture");
    expect(r4AmountAccepts(b, l, 500_000n, undefined)).toBe(true);
    expect(r4AmountAccepts(b, b, 500_000n, undefined)).toBe(false); // zero difference
  });

  it("requires equal Direction", () => {
    const outflow = [mv("L-1", { ref: "INV9", minor: -100_100n })];
    expect(run(bank, outflow).matches).toEqual([]);
  });
});

describe("priority and exclusion (Req 6.2)", () => {
  it("lets a higher-priority match claim a movement before lower rules", () => {
    const outcome = run([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1" }), mv("L-2", { ref: "OTHER", date: "2026-03-11" })]);
    const match = onlyMatch(outcome);
    expect(match).toMatchObject({ ruleId: "R1_EXACT", ledgerMovementId: "L-1" });
    expect(outcome.claimedMovementIds.has("L-2")).toBe(false);
  });

  it("excludes ambiguous movements from lower-priority rules", () => {
    // B-1 is ambiguous under R1 (L-1, L-2); L-3 would be an R3 candidate of B-1.
    const outcome = run(
      [mv("B-1", { ref: "INV1" })],
      [mv("L-1", { ref: "INV1" }), mv("L-2", { ref: "INV1", description: "other" }), mv("L-3", { ref: "ZZZ", date: "2026-03-11" })],
    );
    expect(outcome.matches.map((m) => [m.ruleId, m.ledgerMovementId, m.status])).toEqual(
      expect.arrayContaining([
        ["R1_EXACT", "L-1", "Pending_Review"],
        ["R1_EXACT", "L-2", "Pending_Review"],
      ]),
    );
    expect(outcome.matches).toHaveLength(2);
    expect(outcome.claimedMovementIds.has("L-3")).toBe(false);
  });
});

describe("ambiguity (Req 6.4)", () => {
  it("creates one Ambiguous_Match per movement with ≥2 candidates and one Match per distinct pair", () => {
    // R3: all four movements are mutually compatible; no shared references, distinct descriptions and dates.
    const bank = [mv("B-1", { date: "2026-03-10" }), mv("B-2", { date: "2026-03-11" })];
    const ledger = [mv("L-1", { date: "2026-03-10" }), mv("L-2", { date: "2026-03-12" })];
    const outcome = run(bank, ledger);
    const ambiguous = outcome.anomalies.filter((a) => a.type === "Ambiguous_Match");
    expect(ambiguous).toHaveLength(4);
    expect(outcome.matches).toHaveLength(4);
    expect(outcome.matches.every((m) => m.status === "Pending_Review" && m.ruleId === "R3_AMOUNT_DATE")).toBe(true);
    const ledgerProbe = ambiguous.find((a) => a.evidence.comparedFields["probe.movementId"] === "L-1");
    expect(ledgerProbe?.evidence).toMatchObject({
      candidateMovementIds: ["B-1", "B-2"],
      candidateTotal: 2,
      movementIds: ["B-1", "B-2", "L-1"],
    });
    expect(ledgerProbe?.evidence.comparedFields["saturated"]).toBe(false);
  });

  it("never auto-reconciles a pair covered by Potential_Duplicate or Reference_Collision", () => {
    // Reference_Collision on the bank side: B-1 and B-2 share INV7 with different amounts.
    const outcome = run(
      [mv("B-1", { ref: "INV7" }), mv("B-2", { ref: "INV7", minor: 200_000n })],
      [mv("L-1", { ref: "INV7" }), mv("L-2", { ref: "INV7", minor: 200_000n })],
    );
    expect(outcome.matches).toHaveLength(2);
    expect(outcome.matches.every((m) => m.ruleId === "R1_EXACT" && m.status === "Pending_Review")).toBe(true);
  });
});

describe("candidate cap and saturation (Req 6.19, invariant 5)", () => {
  const ledgerIds = Array.from({ length: 21 }, (_, i) => `L-${String(i + 1).padStart(2, "0")}`);

  it("records the total and the first 20 candidates by Movement_ID, with Pending_Review Matches only for them", () => {
    // R3 with empty references: no Reference_Collision; distinct descriptions avoid Potential_Duplicate.
    const ledger = [...ledgerIds].reverse().map((id) => mv(id, { date: "2026-03-11" }));
    const outcome = run([mv("B-1")], ledger);
    const anomaly = outcome.anomalies.find((a) => a.evidence.comparedFields["probe.movementId"] === "B-1");
    expect(anomaly?.type).toBe("Ambiguous_Match");
    expect(anomaly?.evidence.candidateTotal).toBe(21);
    expect(anomaly?.evidence.candidateMovementIds).toEqual(ledgerIds.slice(0, 20));
    expect(anomaly?.evidence.comparedFields["saturated"]).toBe(true);
    expect(outcome.matches).toHaveLength(20);
    expect(outcome.matches.some((m) => m.ledgerMovementId === "L-21")).toBe(false);
    expect(outcome.saturatedMovementIds.has("B-1")).toBe(true);
    expect(outcome.saturationCandidateIds.has("L-21")).toBe(true);
  });

  it("never auto-reconciles an unrecorded candidate of a saturated movement in a lower-priority rule", () => {
    // R1: B-1 has 21 candidates; L-21 is unrecorded. Under R2, B-2 (date +2) and L-21 are each
    // other's only candidate. Prepass flags are removed so that saturation alone must block.
    const ledger = ledgerIds.map((id) => mv(id, { ref: "INV5" }));
    const bank = [mv("B-1", { ref: "INV5" }), mv("B-2", { ref: "INV5", date: "2026-03-12" })];
    for (const prepass of [NO_FLAGS, undefined]) {
      const outcome = run(bank, ledger, {}, prepass);
      const r2 = outcome.matches.filter((m) => m.ruleId === "R2_REFERENCE");
      expect(r2).toHaveLength(1);
      expect(r2[0]).toMatchObject({ bankMovementId: "B-2", ledgerMovementId: "L-21", status: "Pending_Review" });
      expect(outcome.matches.some((m) => m.status === "Auto_Reconciled")).toBe(false);
    }
  });
});

describe("Auto_Reconciled guard (Req 6.17)", () => {
  function indexed(m: Movement, day = 0): IndexedMovement {
    return { movement: m, side: m.movementId.startsWith("B") ? "bank" : "ledger", day };
  }
  const flags: ReviewFlags = {
    potentialDuplicateIds: new Set(),
    referenceCollisionIds: new Set(),
    ambiguousMovementIds: new Set(),
    saturatedMovementIds: new Set(),
    saturationCandidateIds: new Set(),
  };
  const config = createDefaultRuleConfig();

  it("allows a clean pair and refuses every failing condition", () => {
    const b = indexed(mv("B-1", { ref: "X" }));
    const l = indexed(mv("L-1", { ref: "X" }));
    expect(autoReconcileAllowed("R1_EXACT", b, l, config, flags)).toBe(true);
    expect(autoReconcileAllowed("R4_AMOUNT_DIFFERENCE", b, l, config, flags)).toBe(false);
    expect(autoReconcileAllowed("R3_AMOUNT_DATE", b, l, config, flags)).toBe(false);
    expect(autoReconcileAllowed("R1_EXACT", b, indexed(mv("L-1", { ref: "X" }), 1), config, flags)).toBe(false);
    expect(autoReconcileAllowed("R1_EXACT", b, indexed(mv("L-1", { ref: "X", scope: "DEMO-ACC-002" })), config, flags)).toBe(false);
    expect(autoReconcileAllowed("R1_EXACT", b, indexed(mv("L-1", { ref: "X", minor: 100_001n })), config, flags)).toBe(false);
    expect(autoReconcileAllowed("R1_EXACT", b, indexed(mv("L-1", { ref: "Y" })), config, flags)).toBe(false);
    for (const key of Object.keys(flags) as (keyof ReviewFlags)[]) {
      expect(autoReconcileAllowed("R1_EXACT", b, l, config, { ...flags, [key]: new Set(["L-1"]) })).toBe(false);
    }
  });

  it("keeps zero-amount movements flagged for review out of Auto_Reconciled", () => {
    const outcome = run([mv("B-1", { ref: "Z0", minor: 0n, zeroFlag: true })], [mv("L-1", { ref: "Z0", minor: 0n, zeroFlag: true })]);
    expect(onlyMatch(outcome)).toMatchObject({ ruleId: "R1_EXACT", status: "Pending_Review" });
  });
});

describe("determinism and order independence (Req 6.20)", () => {
  it("produces equal outcomes for permuted inputs", () => {
    const bank = [
      mv("B-1", { ref: "INV1" }),
      mv("B-2", { ref: "INV2", date: "2026-03-12" }),
      mv("B-3", { date: "2026-03-11" }),
      mv("B-4", { ref: "INV9", minor: 400_000n }),
      mv("B-5", { date: "2026-03-10", minor: 300_000n }),
    ];
    const ledger = [
      mv("L-1", { ref: "INV1" }),
      mv("L-2", { ref: "INV2" }),
      mv("L-3", { ref: "QQQ", date: "2026-03-10" }),
      mv("L-4", { ref: "INV9", minor: 400_050n }),
      mv("L-5", { minor: 300_000n, date: "2026-03-09" }),
      mv("L-6", { minor: 300_000n, date: "2026-03-11" }),
    ];
    const first = run(bank, ledger);
    const permuted = [3, 0, 5, 1, 4, 2].flatMap((i) => (ledger[i] === undefined ? [] : [ledger[i]]));
    const second = run([...bank].reverse(), permuted);
    expect(second.matches).toEqual(first.matches);
    expect(second.anomalies).toEqual(first.anomalies);
    expect(first.matches.map((m) => [m.ruleId, m.bankMovementId, m.ledgerMovementId, m.status])).toEqual(
      expect.arrayContaining([
        ["R1_EXACT", "B-1", "L-1", "Auto_Reconciled"],
        ["R2_REFERENCE", "B-2", "L-2", "Auto_Reconciled"],
        ["R4_AMOUNT_DIFFERENCE", "B-4", "L-4", "Pending_Review"],
        ["R3_AMOUNT_DATE", "B-5", "L-5", "Pending_Review"],
        ["R3_AMOUNT_DATE", "B-5", "L-6", "Pending_Review"],
      ]),
    );
  });
});
