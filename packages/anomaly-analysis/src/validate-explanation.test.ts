import type { Anomaly, Explanation, LlmRequest, ReconciliationResult } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { allAnomalyCases, type AnomalyCase } from "../test/all-anomalies.js";
import { BANK_R4, INJECTION, LEDGER_R4, ambiguousCase, r4Case } from "../test/prompt-fixtures.js";
import { findMonetaryTokens } from "./amount-claims.js";
import { explainDeterministic } from "./deterministic.js";
import { createMockLlmProvider, type MockEvidenceMismatchField, type MockLlmBehavior } from "./mock-provider.js";
import { buildExplanationPrompt, type ExplanationResponseBody } from "./prompt.js";
import { EXPLANATION_REJECTION_CODES, supportedAmounts, validateExplanation, type ExplanationRejectionCode } from "./validate-explanation.js";

const CASES = allAnomalyCases();
const r4 = r4Case();

function bodyOf(e: Explanation): ExplanationResponseBody {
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

/** The deterministic Explanation of a case, as a model response body. */
function detBody(c: AnomalyCase): ExplanationResponseBody {
  return bodyOf(explainDeterministic(c.anomaly, c.run));
}

function check(response: unknown, c: AnomalyCase = r4) {
  const text = typeof response === "string" ? response : JSON.stringify(response);
  return validateExplanation(text, c.anomaly, c.run, { source: "AI" });
}

function codeOf(response: unknown, c: AnomalyCase = r4): ExplanationRejectionCode | "OK" {
  const result = check(response, c);
  return result.ok ? "OK" : result.error;
}

function requestFor(anomaly: Anomaly, run: ReconciliationResult): LlmRequest {
  const built = buildExplanationPrompt(anomaly, run);
  if (!built.ok) throw new Error(built.error);
  return built.value;
}

async function mockText(behavior: MockLlmBehavior, c: AnomalyCase = r4): Promise<string> {
  return (await createMockLlmProvider({ behavior }).complete(requestFor(c.anomaly, c.run))).text;
}

function withSummary(body: ExplanationResponseBody, summary: string): ExplanationResponseBody {
  return { ...body, summary };
}

describe("validateExplanation: valid responses", () => {
  it.each(CASES.map((c) => [c.anomaly.type, c] as const))("accepts the deterministic Explanation of %s", (_type, c) => {
    const result = check(detBody(c), c);
    expect(result).toEqual({ ok: true, value: { ...explainDeterministic(c.anomaly, c.run), source: "AI" } });
  });

  it.each(CASES.map((c) => [c.anomaly.type, c] as const))("accepts the default Mock_LLM_Provider output for %s", async (_type, c) => {
    const text = await mockText({ kind: "valid" }, c);
    const result = validateExplanation(text, c.anomaly, c.run, { source: "Simulated_AI" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.source).toBe("Simulated_AI");
      expect(result.value.contractVersion).toBe(1);
      expect(result.value.fallbackReason).toBeUndefined();
    }
  });

  it("lists the codes in check order", () => {
    expect(EXPLANATION_REJECTION_CODES).toEqual([
      "SCHEMA_INVALID",
      "CITATION_INVALID",
      "REVIEW_ACTION_INVALID",
      "EVIDENCE_MISMATCH",
      "UNSUPPORTED_AMOUNT",
    ]);
  });
});

describe("validateExplanation: each Mock_LLM_Provider fault maps to its Fallback_Reason_Code", () => {
  const faults: readonly (readonly [string, MockLlmBehavior, ExplanationRejectionCode])[] = [
    ["invalid_json", { kind: "invalid_json" }, "SCHEMA_INVALID"],
    ["schema_invalid", { kind: "schema_invalid" }, "SCHEMA_INVALID"],
    ["citation_outside_evidence", { kind: "citation_outside_evidence" }, "CITATION_INVALID"],
    ["review_action_outside_list", { kind: "review_action_outside_list" }, "REVIEW_ACTION_INVALID"],
    ...(["amountDifference", "dateDifferenceDays", "movementStatus", "anomalyType", "ruleId"] as const).map(
      (field: MockEvidenceMismatchField) => [`evidence_mismatch ${field}`, { kind: "evidence_mismatch", field }, "EVIDENCE_MISMATCH"] as const,
    ),
    ["unsupported_amount", { kind: "unsupported_amount" }, "UNSUPPORTED_AMOUNT"],
    ["injection_echo", { kind: "injection_echo" }, "EVIDENCE_MISMATCH"],
  ];

  it.each(faults)("%s", async (_name, behavior, expected) => {
    expect(codeOf(await mockText(behavior))).toBe(expected);
  });

  it.each(CASES.map((c) => [c.anomaly.type, c] as const))("unsupported_amount is rejected for %s", async (_type, c) => {
    expect(codeOf(await mockText({ kind: "unsupported_amount" }, c), c)).toBe("UNSUPPORTED_AMOUNT");
  });

  it("an out-of-list Review_Action alone is REVIEW_ACTION_INVALID, not SCHEMA_INVALID", () => {
    expect(codeOf({ ...detBody(r4), recommendations: ["verify_amounts", "approve_match"] })).toBe("REVIEW_ACTION_INVALID");
  });
});

describe("validateExplanation: check order", () => {
  const base = detBody(r4);
  const allDefects: ExplanationResponseBody = {
    ...base,
    anomalyType: "Ambiguous_Match",
    citedMovementIds: [...base.citedMovementIds, "BANK-OTHER"],
    recommendations: ["approve_match"] as unknown as ExplanationResponseBody["recommendations"],
    summary: `${base.summary} It is Manually_Reconciled. USD 999999.00 was paid.`,
  };

  it("returns the earliest failing code as defects are removed one by one", () => {
    expect(codeOf({ ...allDefects, uncertainty: "Certain" })).toBe("SCHEMA_INVALID");
    expect(codeOf(allDefects)).toBe("CITATION_INVALID");
    const cited = { ...allDefects, citedMovementIds: base.citedMovementIds };
    expect(codeOf(cited)).toBe("REVIEW_ACTION_INVALID");
    const actions = { ...cited, recommendations: base.recommendations };
    expect(codeOf(actions)).toBe("EVIDENCE_MISMATCH");
    const typed = { ...actions, anomalyType: base.anomalyType };
    expect(codeOf(typed)).toBe("EVIDENCE_MISMATCH"); // the status claim remains
    const statusless = withSummary(typed, `${base.summary} USD 999999.00 was paid.`);
    expect(codeOf(statusless)).toBe("UNSUPPORTED_AMOUNT");
    expect(codeOf(withSummary(statusless, base.summary))).toBe("OK");
  });
});

describe("validateExplanation: schema step", () => {
  const base = detBody(r4);

  it.each([
    ["non-string input", 42],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
    ["text longer than the response limit", JSON.stringify({ ...base, summary: "x".repeat(70_000) })],
    ["a missing ruleId", JSON.stringify({ ...base, ruleId: undefined })],
    ["a model-supplied source", JSON.stringify({ ...base, source: "AI" })],
    ["a model-supplied fallbackReason", JSON.stringify({ ...base, fallbackReason: "SCHEMA_INVALID" })],
    ["an unknown key", JSON.stringify({ ...base, confidence: 0.9 })],
    ["a summary over 2000 characters", JSON.stringify({ ...base, summary: "a".repeat(2001) })],
    ["recommendations that are not strings", JSON.stringify({ ...base, recommendations: [1] })],
    ["more than 8 recommendations", JSON.stringify({ ...base, recommendations: Array.from({ length: 9 }, () => "verify_amounts") })],
    ["an unlabelled hypothesis", JSON.stringify({ ...base, hypotheses: [{ label: "fact", text: "x" }] })],
    ["a __proto__ key in a fact", `{"anomalyType":"Amount_Difference","ruleId":"R4_AMOUNT_DIFFERENCE","summary":"s","verifiedFacts":[{"field":"amountDifference","value":"2.50","__proto__":{"x":1}}],"hypotheses":[],"recommendations":[],"uncertainty":"Low","citedMovementIds":[]}`],
  ])("rejects %s with SCHEMA_INVALID", (_name, input) => {
    const result = validateExplanation(input, r4.anomaly, r4.run, { source: "AI" });
    expect(result).toEqual({ ok: false, error: "SCHEMA_INVALID" });
  });
});

describe("validateExplanation: citations", () => {
  it("rejects a verified fact about a movement outside the Evidence", () => {
    const base = detBody(r4);
    const facts = [...base.verifiedFacts, { movementId: "BANK-ELSEWHERE", field: "movementStatus", value: "Unmatched" }];
    expect(codeOf({ ...base, verifiedFacts: facts })).toBe("CITATION_INVALID");
  });

  it("accepts citing a subset of the Evidence movements", () => {
    expect(codeOf({ ...detBody(r4), citedMovementIds: [BANK_R4] })).toBe("OK");
  });
});

describe("validateExplanation: evidence step", () => {
  const base = detBody(r4);
  const replaceFact = (movementId: string | undefined, field: string, value: string, currency?: string): ExplanationResponseBody => ({
    ...base,
    verifiedFacts: [
      ...base.verifiedFacts.filter((f) => f.field !== field || f.movementId !== movementId),
      { ...(movementId === undefined ? {} : { movementId }), field, value, ...(currency === undefined ? {} : { currency }) },
    ],
  });

  it("accepts an amount fact written with a different number of trailing zeros", () => {
    expect(codeOf(replaceFact(undefined, "amountDifference", "2.5", "COP"))).toBe("OK");
    expect(codeOf(replaceFact(undefined, "amountDifference", "2.500", "COP"))).toBe("OK");
  });

  it.each([
    ["an amount in another currency", replaceFact(undefined, "amountDifference", "2.50", "USD")],
    ["an amount without currency", replaceFact(undefined, "amountDifference", "2.50")],
    ["an amount one minor unit off above 2^53", replaceFact(BANK_R4, "signedAmount", "90071992547412.42", "COP")],
    ["the ledger amount stated for the bank movement", replaceFact(BANK_R4, "signedAmount", "90071992547409.93", "COP")],
    ["a wrong date", replaceFact(LEDGER_R4, "date", "2026-03-04")],
    ["a wrong direction", replaceFact(BANK_R4, "direction", "Outflow")],
    ["a wrong side", replaceFact(BANK_R4, "source", "ledger")],
    ["a currency on a non-amount fact", replaceFact(BANK_R4, "direction", "Inflow", "COP")],
    ["an unknown fact field", replaceFact(undefined, "matchStatus", "Pending_Review")],
    ["a fact the Evidence does not record", replaceFact(undefined, "candidateTotal", "1")],
    ["a reconciled status claimed in the summary", withSummary(base, `${base.summary} Both movements are Manually_Reconciled.`)],
    ["a spaced status claimed in a hypothesis", { ...base, hypotheses: [{ label: "hypothesis" as const, text: "It was auto-reconciled earlier." }] }],
  ])("rejects %s with EVIDENCE_MISMATCH", (_name, response) => {
    expect(codeOf(response)).toBe("EVIDENCE_MISMATCH");
  });

  it("accepts statuses that hold and lowercase English words", () => {
    const summary = `${base.summary} Both movements are Pending_Review; the match is pending review and may be rejected or reversed later.`;
    expect(codeOf(withSummary(base, summary))).toBe("OK");
  });

  it("does not read an Anomaly_Type name as a status", () => {
    // No R4 movement is Unmatched, so a standalone `Unmatched` would be rejected.
    expect(codeOf(withSummary(base, `${base.summary} This is not an Unmatched_Bank_Movement anomaly.`))).toBe("OK");
    expect(codeOf(withSummary(base, `${base.summary} The bank movement is Unmatched.`))).toBe("EVIDENCE_MISMATCH");
  });

  it("rejects the injection payload echoed with a reconciled-status claim and leaves the result unchanged", async () => {
    const before = structuredClone(r4.run);
    const text = await mockText({ kind: "injection_echo" });
    expect(text).toContain(INJECTION);
    expect(codeOf(text)).toBe("EVIDENCE_MISMATCH");
    expect(r4.run).toEqual(before);
  });
});

describe("validateExplanation: amount step", () => {
  const base = detBody(r4);

  it.each([
    ["the exact bank Signed_Amount above 2^53", "COP 90071992547412.43"],
    ["the absolute ledger amount with comma grouping", "COP 90,071,992,547,409.93"],
    ["the Amount_Difference with the code after the number", "a gap of 2.50 COP."],
    ["the Amount_Difference glued to the code", "(COP2.50)"],
    ["a dollar sign standing for COP", "$2.50"],
    ["dates, IDs, rule IDs, references and counts", "On 2026-03-05 BANK-R4-B and LEDGER-R4-A in DEMO-ACC-001 under R4_AMOUNT_DIFFERENCE share INV1001; 2 days, 25 candidates."],
    ["a number separated from the code by punctuation", "Both are in COP. 3 movements were checked."],
    ["lowercase words that spell currency codes", "all 3 movements; top 5 entries"],
  ])("accepts %s", (_name, sentence) => {
    expect(codeOf(withSummary(base, `${base.summary} ${sentence}`))).toBe("OK");
  });

  it.each([
    ["one minor unit above the bank amount", "COP 90071992547412.44"],
    ["one minor unit below the bank amount", "COP 90071992547412.42"],
    ["the negated Amount_Difference", "COP -2.50"],
    ["the right value in another currency", "USD 2.50"],
    ["more significant decimals than the Scale", "COP 2.501"],
    ["a European-format number", "COP 1.234,56"],
    ["a euro sign", "€2.50"],
    ["an amount after the number", "a charge of 7 COP"],
  ])("rejects %s with UNSUPPORTED_AMOUNT", (_name, sentence) => {
    expect(codeOf(withSummary(base, `${base.summary} ${sentence}`))).toBe("UNSUPPORTED_AMOUNT");
  });

  it("scans hypotheses and fact values too", () => {
    expect(codeOf({ ...base, hypotheses: [{ label: "hypothesis" as const, text: "A fee of COP 3.00 may be missing." }] })).toBe("UNSUPPORTED_AMOUNT");
    const fact = { field: "referenceMatchKind", value: "COP 3.00" };
    const facts = [...base.verifiedFacts.filter((f) => f.field !== "referenceMatchKind"), fact];
    expect(codeOf({ ...base, verifiedFacts: facts })).toBe("EVIDENCE_MISMATCH"); // the fact check comes first
  });

  it("accepts a Scale 0 amount above 2^53 and a Scale 3 amount, exactly", () => {
    const jpy = CASES.find((x) => x.anomaly.type === "Unmatched_Ledger_Movement");
    const kwd = CASES.find((x) => x.anomaly.type === "Unmatched_Bank_Movement");
    if (jpy === undefined || kwd === undefined) throw new Error("fixture missing");
    const jb = detBody(jpy);
    expect(codeOf(withSummary(jb, "It is JPY -90071992547409923."), jpy)).toBe("OK");
    expect(codeOf(withSummary(jb, "It is JPY 90071992547409924."), jpy)).toBe("UNSUPPORTED_AMOUNT");
    const kb = detBody(kwd);
    expect(codeOf(withSummary(kb, "An inflow of KWD 1.5."), kwd)).toBe("OK");
    expect(codeOf(withSummary(kb, "An inflow of KWD 1.501."), kwd)).toBe("UNSUPPORTED_AMOUNT");
  });

  it("does not read an Evidence Normalized_Reference that looks like an amount as one", () => {
    const c = r4Case();
    c.anomaly.evidence.comparedFields["bank.normalizedReference"] = "COP2024";
    c.anomaly.evidence.comparedFields["ledger.normalizedReference"] = "COP2024";
    const body = detBody(c);
    expect(body.summary).toContain("COP2024");
    expect(codeOf(body, c)).toBe("OK");
  });

  it("supported amounts are the Signed_Amounts, their absolute values and the Amount_Difference", () => {
    const fee = CASES.find((x) => x.anomaly.type === "Possible_Bank_Fee");
    if (fee === undefined) throw new Error("fixture missing");
    // Fee_Max_Amount is not a supported amount.
    expect(supportedAmounts(fee.anomaly).map((m) => `${m.currency} ${m.minorUnits.toString()}`)).toEqual(["COP -1500000", "COP 1500000"]);
    expect(codeOf(withSummary(detBody(fee), "The fee limit is COP 50000.00."), fee)).toBe("UNSUPPORTED_AMOUNT");
  });
});

describe("findMonetaryTokens", () => {
  const context = { exemptWords: new Set<string>(), extraCodes: new Set<string>() };

  it("finds code-adjacent and symbol-adjacent numbers only", () => {
    const tokens = findMonetaryTokens("USD 5.00 on 2026-03-15, 3 days, BANK-0001, R4, US$7 and 8 EUR; in GBP. 9 rows", context);
    expect(tokens.map((t) => t.text)).toEqual(["5.00", "US$7", "8"]);
  });

  it("is linear on long adversarial input", () => {
    const text = `${"1,".repeat(20_000)}x USD ${"9".repeat(5000)}`;
    const started = performance.now();
    const tokens = findMonetaryTokens(text, context);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(tokens).toHaveLength(1);
  });
});

describe("validateExplanation: saturated Ambiguous_Match beyond the prompt cap", () => {
  it("rejects the mock's recordedCandidates fact when the prompt omitted candidates", async () => {
    // The prompt lists at most 25 candidates; the mock then states 25 recorded candidates
    // although the Evidence records 30. The validator rejects the false fact.
    const c = ambiguousCase(30, (i) => `ref ${String(i)}`);
    expect(codeOf(await mockText({ kind: "valid" }, c), c)).toBe("EVIDENCE_MISMATCH");
  });
});
