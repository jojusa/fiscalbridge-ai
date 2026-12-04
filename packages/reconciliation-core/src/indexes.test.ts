import { describe, expect, it } from "vitest";
import type { Direction, Movement, Scale } from "@fiscalbridge/financial-contracts";
import {
  amountKey,
  buildCandidateIndexes,
  buildSideIndex,
  dayDifference,
  duplicateSignatureKey,
  membersOf,
  multiMemberBuckets,
  queryWindow,
  sameAmountRefWithinDays,
  sameAmountWithinDays,
  sameDirectionRefWithinDays,
  sameScopeWithinDays,
  unscopedRefKey,
  type BucketIndex,
  type IndexedMovement,
  type SideIndex,
} from "./indexes.js";

interface MovementSpec {
  date?: string;
  minor?: bigint;
  currency?: string;
  scale?: Scale;
  scope?: string;
  ref?: string;
  description?: string;
}

function mv(id: string, spec: MovementSpec = {}): Movement {
  const minor = spec.minor ?? 10_000n;
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  return {
    movementId: id,
    accountScopeId: spec.scope ?? "DEMO-ACC-001",
    date: spec.date ?? "2026-03-10",
    signedAmount: { minorUnits: minor, currency: spec.currency ?? "COP", scale: spec.scale ?? 2 },
    direction,
    originalAmountText: minor.toString(),
    originalReference: spec.ref ?? "",
    normalizedReference: spec.ref ?? "",
    description: spec.description ?? "Synthetic movement",
    originalValues: {},
    sourceRowNumber: 2,
    ...(minor === 0n ? { reviewFlags: ["AMOUNT_ZERO" as const] } : {}),
  };
}

function sideIndex(movements: readonly Movement[], side: "bank" | "ledger" = "ledger"): SideIndex {
  const built = buildSideIndex(side, movements);
  if (!built.ok) throw new Error(built.error);
  return built.value;
}

const ids = (entries: readonly IndexedMovement[]) => entries.map((e) => e.movement.movementId);

/** Plain snapshot of an index: keys in iteration order with member IDs. */
function snapshot(index: BucketIndex) {
  return [...index].map(([key, bucket]) => [key, ids(bucket.byId), ids(bucket.byDay)]);
}

function snapshotSide(index: SideIndex) {
  return {
    movements: ids(index.movements),
    byScope: snapshot(index.byScope),
    byAmount: snapshot(index.byAmount),
    byAmountRef: snapshot(index.byAmountRef),
    byRef: snapshot(index.byRef),
    byDirectionRef: snapshot(index.byDirectionRef),
    byUnscopedRef: snapshot(index.byUnscopedRef),
    byDuplicateSignature: snapshot(index.byDuplicateSignature),
  };
}

function probe(movement: Movement): IndexedMovement {
  const built = sideIndex([movement], "bank").movements[0];
  if (built === undefined) throw new Error("probe not indexed");
  return built;
}

describe("buildSideIndex: order independence", () => {
  const movements = [
    mv("L-05", { ref: "INV7", date: "2026-03-12" }),
    mv("L-01", { ref: "INV7", date: "2026-03-10" }),
    mv("L-03", { ref: "INV9", currency: "USD" }),
    mv("L-02", { ref: "", description: "Wire" }),
    mv("L-04", { ref: "INV7", date: "2026-03-10", scope: "DEMO-ACC-002" }),
    mv("L-06", { minor: -500n, ref: "INV7", date: "2026-03-08" }),
  ];
  const permutations = [movements, [...movements].reverse(), [movements[3], movements[0], movements[5], movements[1], movements[4], movements[2]]];

  it("yields identical keys, key order and bucket contents for every input order", () => {
    const expected = snapshotSide(sideIndex(movements));
    for (const permutation of permutations) {
      expect(snapshotSide(sideIndex(permutation.filter((m): m is Movement => m !== undefined)))).toEqual(expected);
    }
  });

  it("sorts movements and bucket members by Movement_ID, and byDay by day then ID", () => {
    const index = sideIndex([...movements].reverse());
    expect(ids(index.movements)).toEqual(["L-01", "L-02", "L-03", "L-04", "L-05", "L-06"]);
    const cop001 = [...index.byScope.values()].find((b) => b.byId.some((e) => e.movement.movementId === "L-01"));
    expect(ids(cop001?.byId ?? [])).toEqual(["L-01", "L-02", "L-05", "L-06"]);
    expect(ids(cop001?.byDay ?? [])).toEqual(["L-06", "L-01", "L-02", "L-05"]);
  });

  it("iterates every index in ascending key order", () => {
    const index = sideIndex(movements);
    for (const map of [index.byScope, index.byAmount, index.byRef, index.byDuplicateSignature]) {
      const keys = [...map.keys()];
      expect(keys).toEqual([...keys].sort());
    }
  });
});

describe("index keys", () => {
  it("separate currency, Account_Scope_ID, Scale and exact amounts above 2^53", () => {
    const big = 2n ** 53n;
    const index = sideIndex([
      mv("A", { minor: big + 1n }),
      mv("B", { minor: big }),
      mv("C", { minor: big + 1n, currency: "USD" }),
      mv("D", { minor: big + 1n, scope: "DEMO-ACC-002" }),
      mv("E", { minor: big + 1n, scale: 3 }),
      mv("F", { minor: big + 1n }),
    ]);
    expect(index.byAmount.size).toBe(5);
    expect(ids(membersOf(index.byAmount, amountKey(mv("x", { minor: big + 1n }))))).toEqual(["A", "F"]);
    expect(ids(membersOf(index.byAmount, amountKey(mv("x", { minor: big }))))).toEqual(["B"]);
  });

  it("leave empty references out of every reference index", () => {
    const index = sideIndex([mv("A", { ref: "" }), mv("B", { ref: "" })]);
    expect(index.byRef.size).toBe(0);
    expect(index.byAmountRef.size).toBe(0);
    expect(index.byDirectionRef.size).toBe(0);
    expect(index.byUnscopedRef.size).toBe(0);
    expect(index.byScope.size).toBe(1);
  });

  it("group unscoped references across currencies and Account_Scope_IDs", () => {
    const index = sideIndex([
      mv("A", { ref: "INV1" }),
      mv("B", { ref: "INV1", currency: "USD" }),
      mv("C", { ref: "INV1", scope: "DEMO-ACC-002" }),
      mv("D", { ref: "INV2" }),
    ]);
    expect(ids(membersOf(index.byUnscopedRef, unscopedRefKey(mv("x", { ref: "INV1" }))))).toEqual(["A", "B", "C"]);
    expect(index.byRef.size).toBe(4);
    expect(multiMemberBuckets(index.byUnscopedRef).map((b) => ids(b.byId))).toEqual([["A", "B", "C"]]);
  });

  it("build the Potential_Duplicate signature from date, amount, currency and reference or description", () => {
    const index = sideIndex([
      mv("A", { ref: "INV1" }),
      mv("B", { ref: "INV1", scope: "DEMO-ACC-002" }),
      mv("C", { ref: "INV1", date: "2026-03-11" }),
      mv("D", { ref: "", description: "INV1" }),
      mv("E", { ref: "", description: "INV1" }),
      mv("F", { ref: "", description: "INV1 " }),
    ]);
    // Same date and amount for both groups; the "description" tag sorts before "reference".
    // A and B share the signature although their Account_Scope_IDs differ (Requirement 6.7).
    expect(multiMemberBuckets(index.byDuplicateSignature).map((b) => ids(b.byId))).toEqual([
      ["D", "E"],
      ["A", "B"],
    ]);
    expect(duplicateSignatureKey(mv("x", { ref: "AB" }))).not.toBe(duplicateSignatureKey(mv("x", { ref: "", description: "AB" })));
  });

  it("cannot alias two tuples through a separator inside a description", () => {
    const a = duplicateSignatureKey(mv("x", { ref: "", description: 'Pay","2026' }));
    const b = duplicateSignatureKey(mv("x", { ref: "", description: "Pay" }));
    expect(a).not.toBe(b);
  });
});

describe("date-window queries", () => {
  const offsets = [-4, -3, -1, 0, 2, 3, 4];
  const center = "2026-03-10";
  const ledger = sideIndex(
    offsets.map((offset, i) => mv(`L-${String(i)}`, { date: `2026-03-${String(10 + offset).padStart(2, "0")}`, ref: "INV1" })),
  );
  const bankProbe = probe(mv("B-1", { date: center, ref: "INV1" }));

  it("includes ±tolerance days and excludes tolerance + 1", () => {
    const window = sameAmountWithinDays(ledger, bankProbe, 3);
    expect(window.total).toBe(5);
    expect(window.candidates.map((c) => dayDifference(bankProbe, c)).sort((x, y) => x - y)).toEqual([-3, -2, 0, 1, 3]);
    expect(ids(window.candidates)).toEqual(["L-1", "L-2", "L-3", "L-4", "L-5"]);
  });

  it("returns only the same day for tolerance 0 and nothing for a negative tolerance", () => {
    expect(ids(sameAmountRefWithinDays(ledger, bankProbe, 0).candidates)).toEqual(["L-3"]);
    expect(sameAmountWithinDays(ledger, bankProbe, -1)).toEqual({ total: 0, candidates: [] });
  });

  it("covers the whole bucket for a wide tolerance", () => {
    expect(sameScopeWithinDays(ledger, bankProbe, 31).total).toBe(offsets.length);
  });

  it("crosses month boundaries in leap and non-leap years", () => {
    const nonLeap = sideIndex([mv("L-a", { date: "2026-02-25" }), mv("L-b", { date: "2026-02-26" }), mv("L-c", { date: "2026-03-04" })]);
    expect(ids(sameAmountWithinDays(nonLeap, probe(mv("B", { date: "2026-03-01" })), 3).candidates)).toEqual(["L-b", "L-c"]);
    const leap = sideIndex([mv("L-a", { date: "2024-02-26" }), mv("L-b", { date: "2024-02-27" }), mv("L-c", { date: "2024-02-29" })]);
    expect(ids(sameAmountWithinDays(leap, probe(mv("B", { date: "2024-03-01" })), 3).candidates)).toEqual(["L-b", "L-c"]);
    const year = sideIndex([mv("L-a", { date: "2025-12-28" }), mv("L-b", { date: "2025-12-29" })]);
    expect(ids(sameAmountWithinDays(year, probe(mv("B", { date: "2026-01-01" })), 3).candidates)).toEqual(["L-b"]);
  });

  it("reports the full total and the first `limit` candidates by Movement_ID", () => {
    // Window narrower than the bucket (truncated walk over the id-sorted list).
    const partial = sameAmountWithinDays(ledger, bankProbe, 3, 2);
    expect(partial.total).toBe(5);
    expect(ids(partial.candidates)).toEqual(["L-1", "L-2"]);
    // Window equal to the bucket.
    const full = sameAmountWithinDays(ledger, bankProbe, 10, 3);
    expect(full.total).toBe(7);
    expect(ids(full.candidates)).toEqual(["L-0", "L-1", "L-2"]);
  });

  it("returns candidates sorted by Movement_ID even when IDs and days disagree", () => {
    const index = sideIndex([mv("Z", { date: "2026-03-09" }), mv("A", { date: "2026-03-11" }), mv("M", { date: "2026-03-10" }), mv("Q", { date: "2026-03-30" })]);
    expect(ids(sameAmountWithinDays(index, probe(mv("B", { date: center })), 1).candidates)).toEqual(["A", "M", "Z"]);
  });

  it("never returns another currency, Account_Scope_ID or amount", () => {
    const index = sideIndex([
      mv("A", { currency: "USD" }),
      mv("B", { scope: "DEMO-ACC-002" }),
      mv("C", { minor: 10_001n }),
      mv("D"),
    ]);
    const p = probe(mv("B-1"));
    expect(ids(sameAmountWithinDays(index, p, 3).candidates)).toEqual(["D"]);
    expect(ids(sameScopeWithinDays(index, p, 3).candidates)).toEqual(["C", "D"]);
  });

  it("matches on reference only for non-empty references, and on Direction for R4", () => {
    const index = sideIndex([
      mv("A", { ref: "INV1", minor: 10_500n }),
      mv("B", { ref: "INV1", minor: -10_000n }),
      mv("C", { ref: "INV2" }),
      mv("D", { ref: "" }),
    ]);
    expect(ids(sameDirectionRefWithinDays(index, probe(mv("P", { ref: "INV1" })), 3).candidates)).toEqual(["A"]);
    expect(sameDirectionRefWithinDays(index, probe(mv("P", { ref: "" })), 3).total).toBe(0);
    expect(sameAmountRefWithinDays(index, probe(mv("P", { ref: "" })), 3).total).toBe(0);
    expect(ids(sameAmountRefWithinDays(index, probe(mv("P", { ref: "INV2" })), 3).candidates)).toEqual(["C"]);
  });

  it("returns an empty window for a missing bucket", () => {
    expect(queryWindow(undefined, 0, 3)).toEqual({ total: 0, candidates: [] });
  });
});

describe("buildCandidateIndexes", () => {
  it("indexes both sides and tags each movement with its side", () => {
    const built = buildCandidateIndexes([mv("B-1")], [mv("L-1"), mv("L-2")]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.bank.movements.map((e) => e.side)).toEqual(["bank"]);
    expect(built.value.ledger.movements.map((e) => e.side)).toEqual(["ledger", "ledger"]);
  });

  it("returns DATE_INVALID for a movement with a non-existent date", () => {
    expect(buildCandidateIndexes([mv("B-1", { date: "2026-02-30" })], [])).toStrictEqual({ ok: false, error: "DATE_INVALID" });
    expect(buildCandidateIndexes([], [mv("L-1", { date: "2026-02-29" })])).toStrictEqual({ ok: false, error: "DATE_INVALID" });
  });
});
