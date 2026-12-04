import type { Explanation, VerifiedFact } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { r4Case } from "../test/prompt-fixtures.js";
import { explainDeterministic } from "./deterministic.js";
import { explanationSystemPrompt, type ExplanationResponseBody } from "./prompt.js";
import { explanationRejectionDetail, validateExplanation } from "./validate-explanation.js";

/*
 * FB-AI-FIX-02: the real model answer for Amount_Difference fell back with EVIDENCE_MISMATCH and
 * nothing said which check failed. `explanationRejectionDetail` names the failing category with a
 * closed UPPER_SNAKE code (field and status names only, never a value), so it can be logged.
 */

const r4 = r4Case();
const OUTCOME_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function body(e: Explanation = explainDeterministic(r4.anomaly, r4.run)): ExplanationResponseBody {
  return {
    anomalyType: e.anomalyType,
    ...(e.ruleId === undefined ? {} : { ruleId: e.ruleId }),
    summary: e.summary,
    verifiedFacts: e.verifiedFacts,
    hypotheses: e.hypotheses,
    recommendations: e.recommendations,
    uncertainty: e.uncertainty,
    citedMovementIds: e.citedMovementIds,
  };
}

function mapFacts(b: ExplanationResponseBody, edit: (f: VerifiedFact) => VerifiedFact): ExplanationResponseBody {
  return { ...b, verifiedFacts: b.verifiedFacts.map(edit) };
}

function detail(b: unknown): string | undefined {
  const text = JSON.stringify(b);
  const d = explanationRejectionDetail(text, r4.anomaly, r4.run, { source: "AI" });
  // The detail never disagrees with the validator.
  expect(d === undefined).toBe(validateExplanation(text, r4.anomaly, r4.run, { source: "AI" }).ok);
  if (d !== undefined) expect(d).toMatch(OUTCOME_CODE);
  return d;
}

describe("explanationRejectionDetail (FB-AI-FIX-02)", () => {
  it("is undefined for an accepted response", () => {
    expect(detail(body())).toBeUndefined();
  });

  it("names a currency stated on a non-amount fact (the `currency` field fact)", () => {
    const b = mapFacts(body(), (f) => (f.field === "currency" ? { ...f, currency: f.value } : f));
    expect(detail(b)).toBe("FACT_CURRENCY_MOVEMENT_CURRENCY");
  });

  it("names a wrong movement amount without printing it", () => {
    const b = mapFacts(body(), (f) => (f.field === "signedAmount" ? { ...f, value: "999999.99" } : f));
    const d = detail(b);
    expect(d).toBe("FACT_VALUE_MOVEMENT_SIGNED_AMOUNT");
    expect(d).not.toContain("999999");
  });

  it("names a fact that has no reference", () => {
    const b = body();
    expect(detail({ ...b, verifiedFacts: [...b.verifiedFacts, { field: "normalizedReference", value: "INV1001" }] })).toBe(
      "FACT_UNKNOWN_EVIDENCE_NORMALIZED_REFERENCE",
    );
  });

  it("names a status written in free text that holds for no Evidence movement, even negated", () => {
    const b = body();
    expect(detail({ ...b, summary: `${b.summary} It was not Auto_Reconciled.` })).toBe("STATUS_NOT_HELD_AUTO_RECONCILED");
  });

  it("names a changed rule ID and anomaly type", () => {
    expect(detail({ ...body(), ruleId: "R1_EXACT" })).toBe("RULE_ID_MISMATCH");
    expect(detail({ ...body(), anomalyType: "Ambiguous_Match" })).toBe("ANOMALY_TYPE_MISMATCH");
  });

  it("returns the rejection code itself for the other checks", () => {
    expect(detail("not json")).toBe("SCHEMA_INVALID");
    expect(detail({ ...body(), citedMovementIds: ["mv_not_in_evidence"] })).toBe("CITATION_INVALID");
  });
});

describe("system prompt states the validator contract (FB-AI-FIX-02)", () => {
  const system = explanationSystemPrompt();

  it("tells the model that only amount facts carry a currency", () => {
    expect(system).toContain('"currency" is null for every other fact, including the fact whose "field" is "currency"');
  });

  it("tells the model not to name statuses other than the listed ones, not even negated", () => {
    expect(system).toContain("Never name any other status, not even to deny it");
  });
});
