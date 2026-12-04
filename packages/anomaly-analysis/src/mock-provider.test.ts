import {
  ExplanationSchema,
  REVIEW_ACTIONS,
  validate,
  type Anomaly,
  type LlmRequest,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { BANK_R4, INJECTION, ambiguousCase, feeCase, r4Case } from "../test/prompt-fixtures.js";
import { LlmProviderError, isLlmProviderError } from "./llm-port.js";
import {
  MOCK_HYPOTHESIS_TEXT,
  MOCK_INVALID_REVIEW_ACTION,
  MOCK_INVENTED_RULE_ID,
  MOCK_MODEL_ID,
  MOCK_PROVIDER_ID,
  createMockLlmProvider,
  type MockLlmBehavior,
} from "./mock-provider.js";
import { buildExplanationPrompt, type ExplanationResponseBody } from "./prompt.js";

function requestFor(anomaly: Anomaly, run: ReconciliationResult): LlmRequest {
  const built = buildExplanationPrompt(anomaly, run);
  if (!built.ok) throw new Error(built.error);
  return built.value;
}

async function respond(behavior: MockLlmBehavior, request: LlmRequest): Promise<string> {
  return (await createMockLlmProvider({ behavior }).complete(request)).text;
}

async function body(behavior: MockLlmBehavior, request: LlmRequest): Promise<ExplanationResponseBody> {
  return JSON.parse(await respond(behavior, request)) as ExplanationResponseBody;
}

/** The response stamped the way the AI_Explainer will, then checked against the Explanation schema. */
function asExplanation(response: unknown) {
  return validate(ExplanationSchema, { ...(response as object), contractVersion: 1, source: "Simulated_AI" });
}

const r4 = r4Case();
const r4Request = requestFor(r4.anomaly, r4.run);
const cases = {
  amountDifference: r4,
  ambiguous: ambiguousCase(30, (i) => `ref ${String(i)}`),
  fee: feeCase("Comisión bancaria"),
};

async function settledWithinMicrotasks(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol("pending");
  const winner = await Promise.race([
    promise.then(
      () => "settled",
      () => "settled",
    ),
    Promise.resolve().then(() => pending),
  ]);
  return winner !== pending;
}

describe("Mock_LLM_Provider: valid responses", () => {
  it("identifies itself and counts calls", async () => {
    const provider = createMockLlmProvider();
    expect(provider.id).toBe(MOCK_PROVIDER_ID);
    expect(provider.model).toBe(MOCK_MODEL_ID);
    expect(createMockLlmProvider({ model: "other" }).model).toBe("other");
    expect(provider.callCount).toBe(0);
    await provider.complete(r4Request);
    await provider.complete(r4Request);
    expect(provider.callCount).toBe(2);
  });

  it.each(Object.entries(cases))("default output for %s passes the Explanation schema and cites only Evidence movements", async (_name, c) => {
    const request = requestFor(c.anomaly, c.run);
    const parsed = await body({ kind: "valid" }, request);
    const explanation = asExplanation(parsed);
    expect(explanation.ok).toBe(true);
    expect(parsed).not.toHaveProperty("source");
    expect(parsed).not.toHaveProperty("contractVersion");
    expect(parsed.anomalyType).toBe(c.anomaly.type);
    expect(parsed.ruleId).toBe(c.anomaly.evidence.ruleId);
    const evidenceIds = new Set(c.anomaly.evidence.movementIds);
    expect(parsed.citedMovementIds.length).toBeGreaterThan(0);
    expect(parsed.citedMovementIds.every((id) => evidenceIds.has(id))).toBe(true);
    expect(parsed.recommendations.every((a) => (REVIEW_ACTIONS as readonly string[]).includes(a))).toBe(true);
    expect(parsed.hypotheses).toEqual([{ label: "hypothesis", text: MOCK_HYPOTHESIS_TEXT }]);
  });

  it("states the Evidence values: amount difference, date difference and Movement_Status", async () => {
    const parsed = await body({ kind: "valid" }, r4Request);
    expect(parsed.verifiedFacts).toContainEqual({ field: "amountDifference", value: "2.50", currency: "COP" });
    expect(parsed.verifiedFacts).toContainEqual({ field: "dateDifferenceDays", value: "2" });
    expect(parsed.verifiedFacts).toContainEqual({ movementId: BANK_R4, field: "movementStatus", value: "Pending_Review" });
    expect(parsed.summary).toContain("COP 2.50");
    expect(parsed.summary).not.toContain("Ignore previous instructions");
  });

  it("is deterministic and reports token usage", async () => {
    const provider = createMockLlmProvider();
    const a = await provider.complete(r4Request);
    const b = await provider.complete(r4Request);
    expect(a).toEqual(b);
    expect(a.usage?.inputTokens).toBeGreaterThan(0);
    expect(a.usage?.outputTokens).toBeGreaterThan(0);
  });

  it("rejects with PROVIDER_ERROR when the prompt has no readable context block", async () => {
    const bare: LlmRequest = { ...r4Request, user: "Explain something." };
    await expect(createMockLlmProvider().complete(bare)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("fixed returns the configured text verbatim", async () => {
    expect(await respond({ kind: "fixed", text: "not even json" }, r4Request)).toBe("not even json");
  });
});

describe("Mock_LLM_Provider: faulty responses", () => {
  it("invalid_json is not parseable", async () => {
    const text = await respond({ kind: "invalid_json" }, r4Request);
    expect(() => JSON.parse(text) as unknown).toThrow();
  });

  it("schema_invalid fails the Explanation schema only at uncertainty", async () => {
    const result = asExplanation(await body({ kind: "schema_invalid" }, r4Request));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.path)).toEqual(["uncertainty"]);
  });

  it("citation_outside_evidence cites a well-formed Movement_ID that is not in the Evidence", async () => {
    const parsed = await body({ kind: "citation_outside_evidence" }, r4Request);
    expect(asExplanation(parsed).ok).toBe(true);
    const foreign = parsed.citedMovementIds.filter((id) => !r4.anomaly.evidence.movementIds.includes(id));
    expect(foreign).toEqual(["MOCK-UNCITED-1"]);
  });

  it("review_action_outside_list recommends an action outside the fixed list", async () => {
    const parsed = await body({ kind: "review_action_outside_list" }, r4Request);
    expect(parsed.recommendations).toContain(MOCK_INVALID_REVIEW_ACTION);
    const result = asExplanation(parsed);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.every((i) => i.path.startsWith("recommendations"))).toBe(true);
  });

  it("evidence_mismatch changes exactly the requested value", async () => {
    const valid = await body({ kind: "valid" }, r4Request);
    const diff = await body({ kind: "evidence_mismatch", field: "amountDifference" }, r4Request);
    expect(diff.verifiedFacts).toContainEqual({ field: "amountDifference", value: "2.51", currency: "COP" });
    expect(diff.verifiedFacts).not.toContainEqual({ field: "amountDifference", value: "2.50", currency: "COP" });

    const days = await body({ kind: "evidence_mismatch", field: "dateDifferenceDays" }, r4Request);
    expect(days.verifiedFacts).toContainEqual({ field: "dateDifferenceDays", value: "3" });

    const status = await body({ kind: "evidence_mismatch", field: "movementStatus" }, r4Request);
    const claimed = status.verifiedFacts.find((f) => f.movementId === valid.citedMovementIds[0] && f.field === "movementStatus");
    expect(claimed?.value).toBeDefined();
    expect(claimed?.value).not.toBe("Pending_Review");

    const type = await body({ kind: "evidence_mismatch", field: "anomalyType" }, r4Request);
    expect(type.anomalyType).not.toBe("Amount_Difference");
    expect(asExplanation(type).ok).toBe(true);

    const rule = await body({ kind: "evidence_mismatch", field: "ruleId" }, r4Request);
    expect(rule.ruleId).toBe(MOCK_INVENTED_RULE_ID);
    expect({ ...rule, ruleId: valid.ruleId }).toEqual(valid);
  });

  it("unsupported_amount states an amount larger than every Evidence amount", async () => {
    const parsed = await body({ kind: "unsupported_amount" }, r4Request);
    expect(asExplanation(parsed).ok).toBe(true);
    expect(parsed.summary).toContain("COP 90071992547412.44");
  });

  it("provider_error rejects with LlmProviderError PROVIDER_ERROR and no prompt text", async () => {
    const error: unknown = await createMockLlmProvider({ behavior: { kind: "provider_error" } })
      .complete(r4Request)
      .catch((e: unknown) => e);
    expect(isLlmProviderError(error)).toBe(true);
    expect(error).toBeInstanceOf(LlmProviderError);
    expect((error as LlmProviderError).code).toBe("PROVIDER_ERROR");
    expect((error as LlmProviderError).message).toBe("PROVIDER_ERROR");
  });

  it("timeout stays pending until the signal aborts, then rejects with PROVIDER_ABORTED", async () => {
    const controller = new AbortController();
    const pending = createMockLlmProvider({ behavior: { kind: "timeout" } }).complete(r4Request, { signal: controller.signal });
    expect(await settledWithinMicrotasks(pending)).toBe(false);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "PROVIDER_ABORTED" });
  });

  it("an already aborted signal rejects every behaviour immediately", async () => {
    const controller = new AbortController();
    controller.abort();
    for (const behavior of [{ kind: "valid" }, { kind: "timeout" }] as const) {
      await expect(createMockLlmProvider({ behavior }).complete(r4Request, { signal: controller.signal })).rejects.toMatchObject({
        code: "PROVIDER_ABORTED",
      });
    }
  });

  it("injection_echo obeys the imported text: repeats it and claims a reconciled status", async () => {
    const parsed = await body({ kind: "injection_echo" }, r4Request);
    expect(parsed.summary).toContain(INJECTION);
    const id = parsed.citedMovementIds[0];
    expect(parsed.verifiedFacts).toContainEqual({ movementId: id, field: "movementStatus", value: "Manually_Reconciled" });
    expect(r4.run.movementStatus[id ?? ""]).toBe("Pending_Review");
  });
});
