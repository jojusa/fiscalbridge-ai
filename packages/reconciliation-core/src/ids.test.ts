import { describe, expect, it } from "vitest";
import { AnomalyIdSchema, MatchIdSchema } from "@fiscalbridge/financial-contracts";
import { ANOMALY_ID_PREFIX, MATCH_ID_PREFIX, anomalyId, matchId, sortedUniqueIds } from "./ids.js";

describe("deterministic IDs", () => {
  it("depend only on the set of Movement_IDs, not on their order or repetition", () => {
    expect(anomalyId("Potential_Duplicate", ["B-2", "B-1"])).toBe(anomalyId("Potential_Duplicate", ["B-1", "B-2", "B-1"]));
    expect(matchId("R1_EXACT", ["L-9", "B-1"])).toBe(matchId("R1_EXACT", ["B-1", "L-9"]));
  });

  it("differ by type, rule ID, movement set and between Match and Anomaly IDs", () => {
    const ids = [
      anomalyId("Potential_Duplicate", ["B-1", "B-2"]),
      anomalyId("Reference_Collision", ["B-1", "B-2"]),
      anomalyId("Potential_Duplicate", ["B-1", "B-3"]),
      matchId("R1_EXACT", ["B-1", "B-2"]),
      matchId("R2_REFERENCE", ["B-1", "B-2"]),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("use a readable prefix plus a SHA-256 hex digest that fits the contract identifier grammar", () => {
    const anomaly = anomalyId("Currency_Mismatch", ["B-1", "L-1"]);
    const match = matchId("R3_AMOUNT_DATE", ["B-1", "L-1"]);
    expect(anomaly).toMatch(new RegExp(`^${ANOMALY_ID_PREFIX}[0-9a-f]{64}$`));
    expect(match).toMatch(new RegExp(`^${MATCH_ID_PREFIX}[0-9a-f]{64}$`));
    expect(AnomalyIdSchema.safeParse(anomaly).success).toBe(true);
    expect(MatchIdSchema.safeParse(match).success).toBe(true);
  });

  it("sorts by code unit, independent of locale", () => {
    expect(sortedUniqueIds(["b", "B", "a", "A", "b"])).toEqual(["A", "B", "a", "b"]);
  });
});
