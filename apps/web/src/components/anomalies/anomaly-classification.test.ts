import { ANOMALY_TYPES } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { isMessageKey } from "../../i18n/t";
import { ANOMALY_CLASSES, CATEGORIES, CATEGORY_LABELS, PRIORITY_LABELS, compareTypes } from "./anomaly-classification";

describe("anomaly classification", () => {
  it("classifies every Anomaly_Type exactly once", () => {
    expect(Object.keys(ANOMALY_CLASSES).sort()).toEqual([...ANOMALY_TYPES].sort());
  });

  it("uses only known categories and has a label and hint message for each", () => {
    for (const anomalyClass of Object.values(ANOMALY_CLASSES)) expect(CATEGORIES).toContain(anomalyClass.category);
    for (const { label, hint } of Object.values(CATEGORY_LABELS)) {
      expect(isMessageKey(label)).toBe(true);
      expect(isMessageKey(hint)).toBe(true);
    }
    for (const key of Object.values(PRIORITY_LABELS)) expect(isMessageKey(key)).toBe(true);
  });

  it("reserves the critical priority (red) for the reference collision", () => {
    const critical = ANOMALY_TYPES.filter((type) => ANOMALY_CLASSES[type].priority === "critical");
    expect(critical).toEqual(["Reference_Collision"]);
  });

  it("orders types by priority and then by the contract order", () => {
    const ordered = [...ANOMALY_TYPES].sort((a, b) => compareTypes(a, b, ANOMALY_TYPES));
    expect(ordered[0]).toBe("Reference_Collision");
    expect(ordered.at(-1)).toBe("Possible_Bank_Fee");
    expect(ordered).toHaveLength(ANOMALY_TYPES.length);
  });
});
