import { ANOMALY_TYPES, EXPLANATION_SOURCES, MATCH_STATUSES, MOVEMENT_STATUSES } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { TONES } from "../design/tokens";
import { t } from "../i18n/t";
import {
  ANOMALY_TYPE_VISUALS,
  EXPLANATION_SOURCE_VISUALS,
  MATCH_STATUS_VISUALS,
  MOVEMENT_STATUS_VISUALS,
  TONE_CLASSES,
  type StatusVisual,
} from "./status-visuals";

const SETS: readonly (readonly [string, readonly string[], Readonly<Record<string, StatusVisual>>])[] = [
  ["Match_Status", MATCH_STATUSES, MATCH_STATUS_VISUALS],
  ["Movement_Status", MOVEMENT_STATUSES, MOVEMENT_STATUS_VISUALS],
  ["Anomaly_Type", ANOMALY_TYPES, ANOMALY_TYPE_VISUALS],
  ["Explanation_Source", EXPLANATION_SOURCES, EXPLANATION_SOURCE_VISUALS],
];

describe("status visuals (Requirement 11.7)", () => {
  it.each(SETS)("%s values each have a distinct tone, icon and label", (_name, values, visuals) => {
    const entries = values.map((value) => visuals[value]);
    expect(entries.every((entry) => entry !== undefined)).toBe(true);
    const defined = entries.filter((entry): entry is StatusVisual => entry !== undefined);
    expect(new Set(defined.map((entry) => entry.tone)).size).toBe(values.length);
    expect(new Set(defined.map((entry) => entry.icon)).size).toBe(values.length);
    expect(new Set(defined.map((entry) => t(entry.labelKey))).size).toBe(values.length);
  });

  it("has Tailwind classes for every tone, built from the tone's tokens", () => {
    for (const tone of Object.keys(TONES) as (keyof typeof TONES)[]) {
      expect(TONE_CLASSES[tone]).toBe(
        `bg-tone-${tone}-bg text-tone-${tone}-fg border-tone-${tone}-border`,
      );
    }
  });
});
