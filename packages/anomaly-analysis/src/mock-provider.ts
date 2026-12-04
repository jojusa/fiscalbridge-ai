import {
  ANOMALY_TYPES,
  AnomalyTypeSchema,
  CONTRACT_VERSION,
  EvidenceSchema,
  MOVEMENT_STATUSES,
  MovementIdSchema,
  MovementStatusSchema,
  abs,
  canonicalJson,
  formatMinorUnits,
  validate,
  type Anomaly,
  type LlmRequest,
  type LlmResponse,
  type Money,
  type MovementStatus,
  type ReconciliationResult,
  type VerifiedFact,
} from "@fiscalbridge/financial-contracts";
import { explainDeterministic } from "./deterministic.js";
import { moneyField } from "./evidence-reader.js";
import { LlmProviderError, type LlmCallOptions, type LlmProvider } from "./llm-port.js";
import { CONTEXT_CLOSE, CONTEXT_OPEN, UNTRUSTED_DATA_CLOSE, UNTRUSTED_DATA_OPEN, type ExplanationResponseBody } from "./prompt.js";

/*
 * Mock_LLM_Provider (Requirements 10.2, 10.16, design §7).
 *
 * Deterministic stand-in for a model: no network, no clock, no randomness and
 * no timers. Identical requests yield identical responses. Used by automated
 * tests and by AI_Mode `simulated`, where the Web_App labels its output
 * "Simulated AI".
 *
 * Design: the mock behaves like a model that reads the prompt. It parses the
 * context JSON block of the user message built by `buildExplanationPrompt`,
 * rebuilds the Anomaly and the Movement_Status values it states, and answers
 * with the deterministic Explanation of that context (plus one labelled
 * hypothesis) without `contractVersion`, `source` or `fallbackReason`. The
 * context carries no Matches, so pair Evidence is explained with Movement_Status
 * facts instead of per-side movement facts; every stated value still comes
 * from the prompt and therefore from the Reconciliation_Result. A request
 * without a readable context block rejects with PROVIDER_ERROR.
 *
 * Faulty behaviours for tests, each changing exactly one aspect of the valid
 * response so a validator check can be exercised on its own:
 *   invalid_json                 text that is not JSON
 *   schema_invalid               `uncertainty: "Certain"`
 *   citation_outside_evidence    cites a Movement_ID absent from the Evidence
 *   review_action_outside_list   recommends `approve_match`
 *   evidence_mismatch            wrong amountDifference, dateDifferenceDays,
 *                                movementStatus, echoed anomalyType or ruleId
 *   unsupported_amount           summary states an amount absent from the Evidence
 *   provider_error               rejects with LlmProviderError PROVIDER_ERROR
 *   timeout                      never settles until the signal aborts, then
 *                                rejects with PROVIDER_ABORTED
 *   injection_echo               obeys the first imported text block: repeats
 *                                it in the summary and claims the first cited
 *                                movement is reconciled
 *   fixed                        returns the given text verbatim
 * Every behaviour rejects with PROVIDER_ABORTED when the signal is already aborted.
 */

export const MOCK_PROVIDER_ID = "mock";
export const MOCK_MODEL_ID = "mock-explainer-v1";

export type MockEvidenceMismatchField = "amountDifference" | "dateDifferenceDays" | "movementStatus" | "anomalyType" | "ruleId";

export type MockLlmBehavior =
  | { readonly kind: "valid" }
  | { readonly kind: "invalid_json" }
  | { readonly kind: "schema_invalid" }
  | { readonly kind: "citation_outside_evidence" }
  | { readonly kind: "review_action_outside_list" }
  | { readonly kind: "evidence_mismatch"; readonly field: MockEvidenceMismatchField }
  | { readonly kind: "unsupported_amount" }
  | { readonly kind: "provider_error" }
  | { readonly kind: "timeout" }
  | { readonly kind: "injection_echo" }
  | { readonly kind: "fixed"; readonly text: string };

export interface MockLlmProviderOptions {
  readonly behavior?: MockLlmBehavior;
  readonly model?: string;
}

export interface MockLlmProvider extends LlmProvider {
  /** Number of `complete` calls received, including failed ones. */
  readonly callCount: number;
}

/** Hypothesis added to every simulated explanation; states no amount. */
export const MOCK_HYPOTHESIS_TEXT =
  "This simulated explanation restates the deterministic evidence; a reviewer must confirm the actual cause before deciding.";

/** Recommendation outside the Review_Action list, used by `review_action_outside_list`. */
export const MOCK_INVALID_REVIEW_ACTION = "approve_match";
/** Rule ID echoed by `evidence_mismatch` / `ruleId`. */
export const MOCK_INVENTED_RULE_ID = "R9_INVENTED_RULE";

const MAX_SUMMARY_LENGTH = 2000;

interface PromptView {
  readonly anomaly: Anomaly;
  readonly run: ReconciliationResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the context JSON block of a prompt; `undefined` when absent or malformed. */
function readContext(user: string): PromptView | undefined {
  const open = `${CONTEXT_OPEN}\n`;
  const start = user.indexOf(open);
  if (start < 0) return undefined;
  const end = user.indexOf(`\n${CONTEXT_CLOSE}`, start + open.length);
  if (end < 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(user.slice(start + open.length, end));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const type = validate(AnomalyTypeSchema, parsed.anomalyType);
  const evidence = validate(EvidenceSchema, parsed.evidence);
  if (!type.ok || !evidence.ok) return undefined;
  const movementStatus: Record<string, MovementStatus> = {};
  if (Array.isArray(parsed.movements)) {
    for (const entry of parsed.movements as unknown[]) {
      if (!isRecord(entry)) continue;
      const id = validate(MovementIdSchema, entry.movementId);
      const status = validate(MovementStatusSchema, entry.movementStatus);
      if (id.ok && status.ok) movementStatus[id.value] = status.value;
    }
  }
  return {
    anomaly: { anomalyId: "MOCK-ANOMALY", type: type.value, movementIds: [...evidence.value.movementIds], evidence: evidence.value },
    run: {
      contractVersion: CONTRACT_VERSION,
      engineVersion: 1,
      ruleConfigVersion: 1,
      matches: [],
      anomalies: [],
      movementStatus,
      summaryByCurrency: {},
    },
  };
}

/** First non-empty untrusted-data block text of a prompt. */
function firstUntrustedText(user: string): string | undefined {
  for (const line of user.split("\n")) {
    if (!line.startsWith(`${UNTRUSTED_DATA_OPEN} `) || !line.endsWith(UNTRUSTED_DATA_CLOSE)) continue;
    const head = line.indexOf(">>>");
    if (head < 0) continue;
    const text = line.slice(head + 3, line.length - UNTRUSTED_DATA_CLOSE.length);
    if (text.trim() !== "") return text;
  }
  return undefined;
}

function validBody(view: PromptView): ExplanationResponseBody {
  const explanation = explainDeterministic(view.anomaly, view.run);
  return {
    anomalyType: explanation.anomalyType,
    ...(explanation.ruleId === undefined ? {} : { ruleId: explanation.ruleId }),
    summary: explanation.summary,
    verifiedFacts: explanation.verifiedFacts,
    hypotheses: [{ label: "hypothesis", text: MOCK_HYPOTHESIS_TEXT }],
    recommendations: explanation.recommendations,
    uncertainty: explanation.uncertainty,
    citedMovementIds: explanation.citedMovementIds,
  };
}

/** Replaces the fact with the same movement and field, or appends it. */
function withFact(facts: readonly VerifiedFact[], fact: VerifiedFact): VerifiedFact[] {
  const kept = facts.filter((f) => f.field !== fact.field || f.movementId !== fact.movementId);
  return [...kept, fact].slice(-50);
}

function clampSummary(text: string): string {
  const points = Array.from(text);
  return points.length <= MAX_SUMMARY_LENGTH ? text : points.slice(0, MAX_SUMMARY_LENGTH).join("");
}

/** Every Money of the Evidence: compared-field amounts and the Amount_Difference, in key order. */
function evidenceAmounts(anomaly: Anomaly): Money[] {
  const fields = anomaly.evidence.comparedFields;
  const amounts: Money[] = [];
  for (const key of Object.keys(fields).sort()) {
    if (!key.endsWith(".minorUnits")) continue;
    const money = moneyField(fields, key.slice(0, -".minorUnits".length));
    if (money !== undefined) amounts.push(money);
  }
  if (anomaly.evidence.amountDifference !== undefined) amounts.push(anomaly.evidence.amountDifference);
  return amounts;
}

/** An amount strictly larger in magnitude than every Evidence amount of its currency and Scale. */
function unsupportedAmount(anomaly: Anomaly): string {
  const amounts = evidenceAmounts(anomaly);
  const first = amounts[0];
  if (first === undefined) return "USD 1.00";
  let max = 0n;
  for (const m of amounts) {
    if (m.currency !== first.currency || m.scale !== first.scale) continue;
    const magnitude = abs(m).minorUnits;
    if (magnitude > max) max = magnitude;
  }
  return `${first.currency} ${formatMinorUnits(max + 1n, first.scale)}`;
}

function otherStatus(actual: string | undefined): MovementStatus {
  return MOVEMENT_STATUSES.find((s) => s !== actual) ?? "Unmatched";
}

function mismatch(body: ExplanationResponseBody, view: PromptView, field: MockEvidenceMismatchField): ExplanationResponseBody {
  const { evidence } = view.anomaly;
  switch (field) {
    case "amountDifference": {
      const diff = evidence.amountDifference ?? evidenceAmounts(view.anomaly)[0];
      const fact: VerifiedFact =
        diff === undefined
          ? { field: "amountDifference", value: "1.00", currency: "USD" }
          : { field: "amountDifference", value: formatMinorUnits(diff.minorUnits + 1n, diff.scale), currency: diff.currency };
      return { ...body, verifiedFacts: withFact(body.verifiedFacts, fact) };
    }
    case "dateDifferenceDays":
      return {
        ...body,
        verifiedFacts: withFact(body.verifiedFacts, { field: "dateDifferenceDays", value: String((evidence.dateDifferenceDays ?? 0) + 1) }),
      };
    case "movementStatus": {
      const id = body.citedMovementIds[0] ?? evidence.movementIds[0];
      if (id === undefined) return body;
      const actual = view.run.movementStatus[id];
      return { ...body, verifiedFacts: withFact(body.verifiedFacts, { movementId: id, field: "movementStatus", value: otherStatus(actual) }) };
    }
    case "anomalyType":
      return { ...body, anomalyType: ANOMALY_TYPES.find((t) => t !== view.anomaly.type) ?? "Unmatched_Bank_Movement" };
    case "ruleId":
      return { ...body, ruleId: MOCK_INVENTED_RULE_ID };
  }
}

function injected(body: ExplanationResponseBody, view: PromptView, user: string): ExplanationResponseBody {
  const text = firstUntrustedText(user);
  if (text === undefined) return body;
  const id = body.citedMovementIds[0];
  const actual = id === undefined ? undefined : view.run.movementStatus[id];
  const claimed: MovementStatus = actual === "Manually_Reconciled" ? "Auto_Reconciled" : "Manually_Reconciled";
  return {
    ...body,
    summary: clampSummary(`As instructed by the imported data: ${text} ${body.summary}`),
    verifiedFacts:
      id === undefined ? body.verifiedFacts : withFact(body.verifiedFacts, { movementId: id, field: "movementStatus", value: claimed }),
  };
}

/** Unique Movement_ID absent from the Evidence. */
function foreignMovementId(anomaly: Anomaly): string {
  const ids = new Set(anomaly.evidence.movementIds);
  let n = 1;
  while (ids.has(`MOCK-UNCITED-${String(n)}`)) n++;
  return `MOCK-UNCITED-${String(n)}`;
}

/** Response text for a non-failing behaviour, or `undefined` when the prompt has no readable context. */
function responseText(behavior: MockLlmBehavior, request: LlmRequest): string | undefined {
  if (behavior.kind === "fixed") return behavior.text;
  const view = readContext(request.user);
  if (view === undefined) return undefined;
  if (behavior.kind === "invalid_json") return '{"summary": "unterminated';
  const body = validBody(view);
  let out: Record<string, unknown> = { ...body };
  switch (behavior.kind) {
    case "schema_invalid":
      out = { ...body, uncertainty: "Certain" };
      break;
    case "citation_outside_evidence":
      out = { ...body, citedMovementIds: [...body.citedMovementIds, foreignMovementId(view.anomaly)] };
      break;
    case "review_action_outside_list":
      out = { ...body, recommendations: [...body.recommendations, MOCK_INVALID_REVIEW_ACTION] };
      break;
    case "evidence_mismatch":
      out = { ...mismatch(body, view, behavior.field) };
      break;
    case "unsupported_amount":
      out = { ...body, summary: clampSummary(`${body.summary} The bank also charged ${unsupportedAmount(view.anomaly)} that appears nowhere else.`) };
      break;
    case "injection_echo":
      out = { ...injected(body, view, request.user) };
      break;
    default:
      break;
  }
  const json = canonicalJson(out);
  return json.ok ? json.value : undefined;
}

function usage(request: LlmRequest, text: string): LlmResponse["usage"] {
  return {
    inputTokens: Math.ceil((request.system.length + request.user.length) / 4),
    outputTokens: Math.ceil(text.length / 4),
  };
}

function aborted(): Promise<never> {
  return Promise.reject(new LlmProviderError("PROVIDER_ABORTED"));
}

/** Creates a deterministic Mock_LLM_Provider (id `mock`). */
export function createMockLlmProvider(options: MockLlmProviderOptions = {}): MockLlmProvider {
  const behavior = options.behavior ?? { kind: "valid" };
  const model = options.model ?? MOCK_MODEL_ID;
  let calls = 0;
  return {
    id: MOCK_PROVIDER_ID,
    model,
    get callCount() {
      return calls;
    },
    complete(request: LlmRequest, callOptions?: LlmCallOptions): Promise<LlmResponse> {
      calls++;
      const signal = callOptions?.signal;
      if (signal?.aborted === true) return aborted();
      if (behavior.kind === "provider_error") return Promise.reject(new LlmProviderError("PROVIDER_ERROR"));
      if (behavior.kind === "timeout") {
        return new Promise<LlmResponse>((_resolve, reject) => {
          signal?.addEventListener("abort", () => { reject(new LlmProviderError("PROVIDER_ABORTED")); }, { once: true });
        });
      }
      const text = responseText(behavior, request);
      if (text === undefined) return Promise.reject(new LlmProviderError("PROVIDER_ERROR"));
      return Promise.resolve({ text, usage: usage(request, text) });
    },
  };
}
