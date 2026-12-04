import { describe, expect, it } from "vitest";
import { t } from "./t";

/*
 * WCAG 2.5.3 "Label in Name" (axe rule label-content-name-mismatch, serious):
 * when a control has an aria-label, that name must contain the text people see
 * on the control. These cases are the controls that failed the axe run of
 * FB-PACK-PORT-01 (regression tests). Punctuation and case do not matter to
 * the rule, so the check compares letters and digits only.
 */
function words(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function expectNameContainsVisible(name: string, visible: string): void {
  expect(words(name)).toContain(words(visible));
}

describe("accessible names contain the visible text", () => {
  it("explain button of the explanation panel", () => {
    const name = t("explanation.explainAria", { label: "Amount difference", anomalyId: "ANM-1a2b…3c4d" });
    expectNameContainsVisible(name, t("explanation.explain"));
  });

  it("related match links of an anomaly card", () => {
    const name = t("table.matchNumberAria", { number: 2, matchId: "MCH-1a2b…3c4d" });
    expectNameContainsVisible(name, t("table.matchNumber", { number: 2 }));
  });

  it("anomaly filter links keep the badge label and the count in the same order", () => {
    const name = t("dashboard.anomalyLinkAria", { label: "Amount difference", count: 3 });
    expectNameContainsVisible(name, "Amount difference 3");
  });
});
