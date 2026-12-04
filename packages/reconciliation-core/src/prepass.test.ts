import { describe, expect, it } from "vitest";
import {
  AnomalySchema,
  encodeContract,
  validate,
  type Anomaly,
  type AnomalyType,
  type Direction,
  type Movement,
} from "@fiscalbridge/financial-contracts";
import { anomalyId } from "./ids.js";
import { buildCandidateIndexes } from "./indexes.js";
import {
  PREPASS_RULE_ID,
  chunkBalanced,
  detectPrepassAnomalies,
  isCurrencyMismatchPair,
  type PrepassResult,
} from "./prepass.js";

interface MovementSpec {
  date?: string;
  minor?: bigint;
  currency?: string;
  scope?: string;
  ref?: string;
  originalRef?: string;
  description?: string;
}

function mv(id: string, spec: MovementSpec = {}): Movement {
  const minor = spec.minor ?? 10_000n;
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
    description: spec.description ?? "Synthetic movement",
    originalValues: {},
    sourceRowNumber: 2,
  };
}

function prepass(bank: readonly Movement[], ledger: readonly Movement[], cap = 20): PrepassResult {
  const indexes = buildCandidateIndexes(bank, ledger);
  if (!indexes.ok) throw new Error(indexes.error);
  return detectPrepassAnomalies(indexes.value, cap);
}

function ofType(result: PrepassResult, type: AnomalyType): Anomaly[] {
  return result.anomalies.filter((a) => a.type === type);
}

function expectContractValid(anomalies: readonly Anomaly[]): void {
  for (const anomaly of anomalies) {
    const encoded = encodeContract(AnomalySchema, anomaly);
    expect(encoded.ok, JSON.stringify(encoded)).toBe(true);
    if (!encoded.ok) return;
    const checked = validate(AnomalySchema, JSON.parse(JSON.stringify(encoded.value)));
    expect(checked.ok, JSON.stringify(checked)).toBe(true);
  }
}

function expectWellFormed(result: PrepassResult): void {
  expectContractValid(result.anomalies);
  const ids = result.anomalies.map((a) => a.anomalyId);
  expect(ids).toEqual([...ids].sort());
  expect(new Set(ids).size).toBe(ids.length);
  for (const anomaly of result.anomalies) {
    expect(anomaly.movementIds).toEqual([...anomaly.movementIds].sort());
    expect(anomaly.evidence.movementIds).toEqual(anomaly.movementIds);
    expect(anomaly.anomalyId).toBe(anomalyId(anomaly.type, anomaly.movementIds));
    expect(anomaly.evidence.ruleId).toBe(PREPASS_RULE_ID);
    expect(anomaly.evidence.amountDifference).toBeUndefined();
  }
}

describe("Potential_Duplicate (Req 6.7)", () => {
  it("groups movements of one source with equal date, amount, currency and reference", () => {
    const result = prepass([mv("B-2", { ref: "INV1" }), mv("B-1", { ref: "INV1", originalRef: "inv-1" }), mv("B-3", { ref: "INV2" })], []);
    expectWellFormed(result);
    const [dup, ...rest] = ofType(result, "Potential_Duplicate");
    expect(rest).toEqual([]);
    expect(dup?.movementIds).toEqual(["B-1", "B-2"]);
    expect(dup?.evidence.comparedFields).toMatchObject({
      source: "bank",
      date: "2026-03-10",
      "signedAmount.minorUnits": "10000",
      "signedAmount.currency": "COP",
      signatureBasis: "reference",
      normalizedReference: "INV1",
      referenceMatchKind: "Normalized",
      "members.0.originalReference": "inv-1",
      "members.1.originalReference": "INV1",
      groupSize: "2",
    });
    expect([...result.potentialDuplicateIds].sort()).toEqual(["B-1", "B-2"]);
  });

  it("uses the description when the reference is empty", () => {
    const result = prepass([], [mv("L-1", { description: "Wire" }), mv("L-2", { description: "Wire" }), mv("L-3", { description: "Other" })]);
    expectWellFormed(result);
    const dups = ofType(result, "Potential_Duplicate");
    expect(dups.map((a) => a.movementIds)).toEqual([["L-1", "L-2"]]);
    expect(dups[0]?.evidence.comparedFields).toMatchObject({ source: "ledger", signatureBasis: "description", description: "Wire" });
    expect(dups[0]?.evidence.comparedFields).not.toHaveProperty("referenceMatchKind");
  });

  it("never groups across sources, dates, amounts or currencies, and keeps amounts above 2^53 exact", () => {
    const big = 2n ** 53n;
    const result = prepass(
      [mv("B-1", { ref: "X", minor: big + 1n }), mv("B-2", { ref: "Y", minor: big }), mv("B-3", { ref: "Y", minor: big + 1n })],
      [mv("L-1", { ref: "X", minor: big + 1n })],
    );
    expect(ofType(result, "Potential_Duplicate")).toEqual([]);
    const separate = prepass([mv("B-1", { ref: "A", minor: big + 1n }), mv("B-2", { ref: "A", minor: big + 1n })], []);
    expect(ofType(separate, "Potential_Duplicate")[0]?.evidence.comparedFields["signedAmount.minorUnits"]).toBe((big + 1n).toString());
    expect(prepass([mv("B-1", { ref: "A" }), mv("B-2", { ref: "A", date: "2026-03-11" })], []).potentialDuplicateIds.size).toBe(0);
    expect(prepass([mv("B-1", { ref: "A" }), mv("B-2", { ref: "A", currency: "USD" })], []).potentialDuplicateIds.size).toBe(0);
  });
});

describe("Reference_Collision (Req 6.18)", () => {
  it("flags one-source movements sharing a reference that are not one Potential_Duplicate group", () => {
    const result = prepass([mv("B-1", { ref: "INV1" }), mv("B-2", { ref: "INV1", minor: 20_000n }), mv("B-3", { ref: "INV2" })], []);
    expectWellFormed(result);
    const collisions = ofType(result, "Reference_Collision");
    expect(collisions.map((a) => a.movementIds)).toEqual([["B-1", "B-2"]]);
    expect(collisions[0]?.evidence.comparedFields).toMatchObject({ source: "bank", normalizedReference: "INV1", referenceMatchKind: "Exact" });
    expect([...result.referenceCollisionIds].sort()).toEqual(["B-1", "B-2"]);
    expect(result.potentialDuplicateIds.size).toBe(0);
  });

  it("skips a reference group that is exactly one Potential_Duplicate group", () => {
    const result = prepass([mv("B-1", { ref: "INV1" }), mv("B-2", { ref: "INV1" })], []);
    expect(ofType(result, "Reference_Collision")).toEqual([]);
    expect(result.referenceCollisionIds.size).toBe(0);
    expect(result.potentialDuplicateIds.size).toBe(2);
  });

  it("covers the duplicates too when another movement shares the reference", () => {
    const result = prepass([mv("B-1", { ref: "INV1" }), mv("B-2", { ref: "INV1" }), mv("B-3", { ref: "INV1", date: "2026-03-12" })], []);
    expectWellFormed(result);
    expect(ofType(result, "Potential_Duplicate").map((a) => a.movementIds)).toEqual([["B-1", "B-2"]]);
    expect(ofType(result, "Reference_Collision").map((a) => a.movementIds)).toEqual([["B-1", "B-2", "B-3"]]);
  });

  it("ignores currency and Account_Scope_ID, as the requirement does, and never crosses sources", () => {
    const result = prepass(
      [mv("B-1", { ref: "INV1" }), mv("B-2", { ref: "INV1", currency: "USD" }), mv("B-3", { ref: "INV1", scope: "DEMO-ACC-002" })],
      [mv("L-1", { ref: "INV1" })],
    );
    expectWellFormed(result);
    const collisions = ofType(result, "Reference_Collision");
    expect(collisions.map((a) => a.movementIds)).toEqual([["B-1", "B-2", "B-3"]]);
    expect(collisions[0]?.evidence.comparedFields).toMatchObject({ "members.1.currency": "USD" });
    expect(result.referenceCollisionIds.has("L-1")).toBe(false);
  });

  it("ignores empty references", () => {
    const result = prepass([mv("B-1", { description: "a" }), mv("B-2", { description: "b" })], []);
    expect(result.anomalies).toEqual([]);
  });
});

describe("Currency_Mismatch (Req 6.6)", () => {
  it("flags a bank and a ledger movement with equal reference and different currency", () => {
    const bank = mv("B-1", { ref: "INV1", currency: "USD", date: "2026-03-12" });
    const ledger = mv("L-1", { ref: "INV1", originalRef: "INV-1", date: "2026-03-10" });
    const result = prepass([bank], [ledger]);
    expectWellFormed(result);
    const mismatches = ofType(result, "Currency_Mismatch");
    expect(mismatches.map((a) => a.movementIds)).toEqual([["B-1", "L-1"]]);
    expect(mismatches[0]?.evidence.dateDifferenceDays).toBe(2);
    expect(mismatches[0]?.evidence.comparedFields).toMatchObject({
      normalizedReference: "INV1",
      referenceMatchKind: "Normalized",
      "bank.currency": "USD",
      "ledger.currency": "COP",
      "bank.0.originalReference": "INV1",
      "ledger.0.originalReference": "INV-1",
    });
    expect([...result.currencyMismatchIds].sort()).toEqual(["B-1", "L-1"]);
    expect(isCurrencyMismatchPair(bank, ledger)).toBe(true);
  });

  it("does not flag equal currencies, different references or empty references", () => {
    expect(prepass([mv("B-1", { ref: "INV1" })], [mv("L-1", { ref: "INV1", minor: 1n })]).anomalies).toEqual([]);
    expect(prepass([mv("B-1", { ref: "INV1", currency: "USD" })], [mv("L-1", { ref: "INV2" })]).anomalies).toEqual([]);
    expect(prepass([mv("B-1", { currency: "USD" })], [mv("L-1")]).anomalies).toEqual([]);
    expect(isCurrencyMismatchPair(mv("B-1", { currency: "USD" }), mv("L-1"))).toBe(false);
    expect(isCurrencyMismatchPair(mv("B-1", { ref: "A" }), mv("L-1", { ref: "A" }))).toBe(false);
  });

  it("creates one anomaly per (reference, bank currency, ledger currency) with different currencies", () => {
    const result = prepass(
      [mv("B-1", { ref: "R", currency: "USD" }), mv("B-2", { ref: "R", minor: 5n })],
      [mv("L-1", { ref: "R" }), mv("L-2", { ref: "R", currency: "EUR" })],
    );
    expectWellFormed(result);
    const groups = ofType(result, "Currency_Mismatch").map((a) => [a.evidence.comparedFields["bank.currency"], a.evidence.comparedFields["ledger.currency"]]);
    expect(groups.sort()).toEqual([
      ["COP", "EUR"],
      ["USD", "COP"],
      ["USD", "EUR"],
    ]);
  });
});

describe("group size bound", () => {
  it("chunkBalanced splits into the fewest chunks of nearly equal size", () => {
    expect(chunkBalanced([1, 2, 3], 3)).toEqual([[1, 2, 3]]);
    expect(chunkBalanced([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5], [6, 7]]);
    expect(chunkBalanced([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("splits a large duplicate group into capped anomalies that cover every member once", () => {
    const bank = Array.from({ length: 7 }, (_, i) => mv(`B-${String(i)}`, { ref: "SAME" }));
    const result = prepass(bank, [], 3);
    expectWellFormed(result);
    const dups = ofType(result, "Potential_Duplicate");
    expect(dups.map((a) => a.movementIds.length).sort()).toEqual([2, 2, 3]);
    expect(dups.flatMap((a) => a.movementIds).sort()).toEqual(bank.map((m) => m.movementId).sort());
    for (const dup of dups) expect(dup.evidence.comparedFields).toMatchObject({ groupSize: "7", chunkCount: "3" });
    expect(result.potentialDuplicateIds.size).toBe(7);
    expect(ofType(result, "Reference_Collision")).toEqual([]);
  });

  it("bounds Currency_Mismatch anomalies while pairing every chunk with the other side", () => {
    const bank = Array.from({ length: 5 }, (_, i) => mv(`B-${String(i)}`, { ref: "R", minor: BigInt(i + 1) }));
    const result = prepass(bank, [mv("L-1", { ref: "R", currency: "USD" })], 4);
    expectWellFormed(result);
    const mismatches = ofType(result, "Currency_Mismatch");
    expect(mismatches).toHaveLength(3);
    for (const anomaly of mismatches) {
      expect(anomaly.movementIds.length).toBeLessThanOrEqual(4);
      expect(anomaly.movementIds).toContain("L-1");
      // Date_Difference_Days only for a chunk that is exactly one bank-ledger pair.
      expect(anomaly.evidence.dateDifferenceDays).toBe(anomaly.movementIds.length === 2 ? 0 : undefined);
    }
    expect(new Set(mismatches.flatMap((a) => a.movementIds))).toEqual(new Set([...bank.map((m) => m.movementId), "L-1"]));
    // The bank group is also a Reference_Collision, chunked to the cap.
    for (const collision of ofType(result, "Reference_Collision")) expect(collision.movementIds.length).toBeLessThanOrEqual(4);
  });
});

describe("determinism and order independence (Req 6.20)", () => {
  const bank = [
    mv("B-1", { ref: "INV1" }),
    mv("B-2", { ref: "INV1" }),
    mv("B-3", { ref: "INV1", minor: 7n }),
    mv("B-4", { ref: "INV9", currency: "USD" }),
    mv("B-5", { description: "Wire" }),
    mv("B-6", { description: "Wire" }),
  ];
  const ledger = [mv("L-1", { ref: "INV9" }), mv("L-2", { ref: "INV1", currency: "EUR" }), mv("L-3", { ref: "INV9", minor: 3n })];

  it("produces identical output for every input permutation", () => {
    const expected = prepass(bank, ledger);
    expectWellFormed(expected);
    expect(expected.anomalies.length).toBeGreaterThan(0);
    const permutations: [Movement[], Movement[]][] = [
      [[...bank].reverse(), [...ledger].reverse()],
      [[bank[3], bank[0], bank[5], bank[1], bank[4], bank[2]].filter((m): m is Movement => m !== undefined), [ledger[2], ledger[0], ledger[1]].filter((m): m is Movement => m !== undefined)],
    ];
    for (const [b, l] of permutations) {
      const actual = prepass(b, l);
      expect(actual.anomalies).toEqual(expected.anomalies);
      expect([...actual.potentialDuplicateIds].sort()).toEqual([...expected.potentialDuplicateIds].sort());
      expect([...actual.referenceCollisionIds].sort()).toEqual([...expected.referenceCollisionIds].sort());
      expect([...actual.currencyMismatchIds].sort()).toEqual([...expected.currencyMismatchIds].sort());
    }
  });

  it("returns no anomalies for empty input", () => {
    const result = prepass([], []);
    expect(result.anomalies).toEqual([]);
    expect(result.potentialDuplicateIds.size + result.referenceCollisionIds.size + result.currencyMismatchIds.size).toBe(0);
  });
});
