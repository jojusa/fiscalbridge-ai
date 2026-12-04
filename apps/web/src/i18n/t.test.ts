import {
  ANOMALY_TYPES,
  EXPLANATION_SOURCES,
  FALLBACK_REASON_CODES,
  IMPORT_WARNING_CODES,
  MATCH_STATUSES,
  MOVEMENT_STATUSES,
  ROW_ERROR_CODES,
} from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { codeMessage, isMessageKey, t } from "./t";

describe("t()", () => {
  it("returns the required synthetic-data notice verbatim (Requirement 11.13)", () => {
    expect(t("notice.synthetic")).toBe("Demo with synthetic data. Not production financial software.");
  });

  it("returns the required simulated-AI banner verbatim (Requirement 11.14)", () => {
    expect(t("banner.simulatedAi")).toBe("Simulated AI: explanations come from a mock provider, not a real model.");
  });

  it("interpolates parameters as plain text in one pass", () => {
    expect(t("code.UNKNOWN", { code: "SOMETHING" })).toBe("Unexpected error (code SOMETHING).");
    // Markup stays literal text (React escapes it on render) and a nested placeholder is not expanded.
    expect(t("code.UNKNOWN", { code: "<b>{code}</b>" })).toBe("Unexpected error (code <b>{code}</b>).");
  });

  it("leaves unknown placeholders as written and ignores inherited properties", () => {
    expect(t("code.UNKNOWN")).toBe("Unexpected error (code {code}).");
    expect(t("code.UNKNOWN", { other: "x" })).toBe("Unexpected error (code {code}).");
    const inherited = Object.create({ code: "INHERITED" }) as Record<string, string>;
    expect(t("code.UNKNOWN", inherited)).toBe("Unexpected error (code {code}).");
  });
});

describe("catalog coverage", () => {
  it("has a label for every Match_Status, Movement_Status, Anomaly_Type and Explanation_Source", () => {
    const keys = [
      ...MATCH_STATUSES.map((s) => `matchStatus.${s}`),
      ...MOVEMENT_STATUSES.map((s) => `movementStatus.${s}`),
      ...ANOMALY_TYPES.map((s) => `anomalyType.${s}`),
      ...EXPLANATION_SOURCES.map((s) => `explanationSource.${s}`),
    ];
    expect(keys.filter((key) => !isMessageKey(key))).toEqual([]);
  });

  it("has a message for every row error, import warning and fallback reason code", () => {
    const codes = [...ROW_ERROR_CODES, ...IMPORT_WARNING_CODES, ...FALLBACK_REASON_CODES];
    expect(codes.filter((code) => !isMessageKey(`code.${code}`))).toEqual([]);
  });

  it("tells real, simulated and fallback explanations apart (FB-AI-REAL-01)", () => {
    expect(t("banner.realAi")).toContain("external language model");
    expect(t("banner.realAi")).toContain("never sent");
    expect(t("banner.realAi")).not.toBe(t("banner.simulatedAi"));
    expect(t("code.AI_DATA_NOT_AUTHORIZED")).toContain("deterministic explanation");
    expect(t("code.AI_INPUT_TOO_LARGE")).toContain("deterministic explanation");
  });

  it("uses the explanation source labels of Requirement 10.12", () => {
    expect(t("explanationSource.AI")).toBe("AI-generated");
    expect(t("explanationSource.Simulated_AI")).toBe("Simulated AI (mock provider)");
    expect(t("explanationSource.Deterministic")).toBe("Deterministic");
  });
});

describe("codeMessage()", () => {
  it("returns the catalog message of a known code", () => {
    expect(codeMessage("VERSION_CONFLICT")).toBe(t("code.VERSION_CONFLICT"));
  });

  it("falls back to the generic message naming an unknown code", () => {
    expect(codeMessage("NOT_A_REAL_CODE")).toBe("Unexpected error (code NOT_A_REAL_CODE).");
    expect(codeMessage("__proto__")).toBe("Unexpected error (code __proto__).");
  });
});
