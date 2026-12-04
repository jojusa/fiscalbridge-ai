import {
  CONTRACT_VERSION,
  ExplanationSchema,
  MAX_LLM_RESPONSE_LENGTH,
  REVIEW_ACTIONS,
  abs,
  err,
  formatMoney,
  isScale,
  ok,
  validate,
  type Anomaly,
  type Explanation,
  type FallbackReasonCode,
  type Money,
  type ReconciliationResult,
  type Result,
  type VerifiedFact,
} from "@fiscalbridge/financial-contracts";
import { decimalEquals, findMonetaryTokens, isSupportedToken, type AmountContext } from "./amount-claims.js";
import { collectVerifiableFacts } from "./deterministic.js";
import { EVIDENCE_FACT_FIELDS, MOVEMENT_FACT_FIELDS, moneyField, movementStatusOf } from "./evidence-reader.js";

/*
 * Relational Explanation validator (Requirements 3.6, 10.5, 10.6, 10.14,
 * 10.15, design §7, financial invariant 10).
 *
 * `validateExplanation` checks the raw text of an LLM response against the
 * Anomaly and the Reconciliation_Result and returns either the stamped
 * Explanation or the Fallback_Reason_Code of the first failing check. It is
 * pure, never throws, and reads nothing but its arguments; the AI_Explainer
 * (task 11.5) maps a failure to the deterministic Explanation with that code.
 * Validation never changes the Anomaly, a Match or a movement.
 *
 * Checks, in this order; the first failure wins:
 *
 *  1. SCHEMA_INVALID
 *     - the text is longer than MAX_LLM_RESPONSE_LENGTH or is not JSON;
 *     - the JSON is not an object with exactly the keys of
 *       ExplanationResponseBody: anomalyType, ruleId, summary, verifiedFacts,
 *       hypotheses, recommendations, uncertainty, citedMovementIds. ruleId is
 *       required because Requirement 10.5 asks the model to echo it;
 *       `contractVersion`, `source`, `fallbackReason` or any other key from
 *       the model is rejected;
 *     - recommendations is not an array of at most 8 strings of 1-64 characters;
 *     - after stamping `contractVersion` and `source`, the value breaks the
 *       Explanation schema (types, enums, lengths, `__proto__` keys), checked
 *       with recommendations set aside so that an out-of-list Review_Action is
 *       reported by check 3 and not here (Requirement 10.6).
 *  2. CITATION_INVALID: an entry of citedMovementIds or the movementId of a
 *     verified fact is not a Movement_ID of the Anomaly Evidence.
 *  3. REVIEW_ACTION_INVALID: a recommendation is not in the fixed
 *     Review_Action list.
 *  4. EVIDENCE_MISMATCH (Requirement 10.14):
 *     - the echoed anomalyType differs from the Anomaly_Type, or the echoed
 *       ruleId differs from the Evidence rule ID;
 *     - a verified fact is not one of the reference facts or differs from it.
 *       The reference facts are those the deterministic template derives from
 *       the Evidence (collectVerifiableFacts), plus amountDifference,
 *       dateDifferenceDays and candidateTotal of the Evidence and the
 *       Movement_Status of every Evidence movement. A fact whose
 *       (movementId, field) has no reference cannot be verified and is
 *       rejected, as is any field outside the fact vocabulary. Amount facts
 *       must carry the reference Currency_Code and the same value at its
 *       Scale (`2.5` equals `2.50`); other facts must match the reference
 *       text exactly and carry no currency. An amount stated under another
 *       movement's ID or in another currency therefore fails;
 *     - the summary or a hypothesis names a status that holds for no
 *       Evidence movement (Movement_Status) and no Match between Evidence
 *       movements (Match_Status). Status names are the enum identifiers
 *       written exactly (`Manually_Reconciled`, `Rejected`, `Unmatched`) and
 *       the two-word statuses in any letter case with `_`, `-` or a space
 *       (`manually reconciled`, `auto-reconciled`, `pending review`).
 *       Lowercase single words (`rejected`, `reversed`) are ordinary
 *       English and are not read as statuses. Day counts in free text are
 *       not checked; Date_Difference_Days is checked as a verified fact.
 *  5. UNSUPPORTED_AMOUNT (Requirement 10.15): a monetary token in the summary,
 *     a hypothesis or a verified-fact value does not equal a Signed_Amount, an
 *     absolute Signed_Amount or the Amount_Difference of the Evidence. The
 *     token grammar is documented in amount-claims.ts.
 *
 * Bounded work: the input is capped at MAX_LLM_RESPONSE_LENGTH characters
 * before parsing, the schema caps every list and text, and every scan is
 * linear in the text it reads.
 */

/** Fallback_Reason_Codes the validator can return, in check order. */
export const EXPLANATION_REJECTION_CODES = [
  "SCHEMA_INVALID",
  "CITATION_INVALID",
  "REVIEW_ACTION_INVALID",
  "EVIDENCE_MISMATCH",
  "UNSUPPORTED_AMOUNT",
] as const satisfies readonly FallbackReasonCode[];
export type ExplanationRejectionCode = (typeof EXPLANATION_REJECTION_CODES)[number];

/** Explanation_Source stamped on an accepted generative response. */
export interface ExplanationStamp {
  readonly source: "AI" | "Simulated_AI";
}

const RESPONSE_KEYS: ReadonlySet<string> = new Set([
  "anomalyType",
  "ruleId",
  "summary",
  "verifiedFacts",
  "hypotheses",
  "recommendations",
  "uncertainty",
  "citedMovementIds",
]);
const MAX_RECOMMENDATIONS = 8;
const MAX_RECOMMENDATION_LENGTH = 64;
const REVIEW_ACTION_SET: ReadonlySet<string> = new Set(REVIEW_ACTIONS);

/** Exact enum identifiers, whole words (an underscore continues a word, so `Unmatched_Bank_Movement` is not `Unmatched`). */
const EXACT_STATUS_NAMES = [
  "Auto_Reconciled",
  "Manually_Reconciled",
  "Pending_Review",
  "Unmatched",
  "Rejected",
  "Superseded",
  "Reversed",
] as const;
const SPACED_STATUS_PATTERNS: readonly { readonly status: string; readonly pattern: RegExp }[] = [
  { status: "Auto_Reconciled", pattern: /\bauto[_\- ]reconciled\b/i },
  { status: "Manually_Reconciled", pattern: /\bmanually[_\- ]reconciled\b/i },
  { status: "Pending_Review", pattern: /\bpending[_\- ]review\b/i },
];
const EXACT_STATUS_PATTERNS = EXACT_STATUS_NAMES.map((status) => ({ status, pattern: new RegExp(`\\b${status}\\b`) }));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------- 1. schema

function parseResponse(text: unknown, stamp: ExplanationStamp): Result<{ explanation: Explanation; recommendations: string[] }, "SCHEMA_INVALID"> {
  if (typeof text !== "string" || text.length > MAX_LLM_RESPONSE_LENGTH) return err("SCHEMA_INVALID");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return err("SCHEMA_INVALID");
  }
  if (!isRecord(parsed)) return err("SCHEMA_INVALID");
  const keys = Object.keys(parsed);
  if (keys.length !== RESPONSE_KEYS.size || !keys.every((k) => RESPONSE_KEYS.has(k))) return err("SCHEMA_INVALID");

  const recommendations = parsed.recommendations;
  if (
    !Array.isArray(recommendations) ||
    recommendations.length > MAX_RECOMMENDATIONS ||
    !recommendations.every((r): r is string => typeof r === "string" && r.length >= 1 && r.length <= MAX_RECOMMENDATION_LENGTH)
  ) {
    return err("SCHEMA_INVALID");
  }

  const stamped = validate(ExplanationSchema, { ...parsed, recommendations: [], contractVersion: CONTRACT_VERSION, source: stamp.source });
  if (!stamped.ok) return err("SCHEMA_INVALID");
  return ok({ explanation: stamped.value, recommendations: [...recommendations] });
}

// ---------------------------------------------------------------- 2. citations

function citationsValid(explanation: Explanation, anomaly: Anomaly): boolean {
  const evidenceIds = new Set(anomaly.evidence.movementIds);
  return (
    explanation.citedMovementIds.every((id) => evidenceIds.has(id)) &&
    explanation.verifiedFacts.every((fact) => fact.movementId === undefined || evidenceIds.has(fact.movementId))
  );
}

// ---------------------------------------------------------------- 4. evidence

function factKey(movementId: string | undefined, field: string): string {
  return `${movementId ?? ""}\u0000${field}`;
}

/** Reference facts keyed by (movementId, field); the first value for a key wins. */
function referenceFacts(anomaly: Anomaly, run: ReconciliationResult): Map<string, VerifiedFact> {
  const facts = new Map<string, VerifiedFact>();
  const put = (fact: VerifiedFact): void => {
    const key = factKey(fact.movementId, fact.field);
    if (!facts.has(key)) facts.set(key, fact);
  };
  for (const fact of collectVerifiableFacts(anomaly, run)) put(fact);
  const { evidence } = anomaly;
  if (evidence.amountDifference !== undefined) {
    put({ field: "amountDifference", value: formatMoney(evidence.amountDifference), currency: evidence.amountDifference.currency });
  }
  if (evidence.dateDifferenceDays !== undefined) put({ field: "dateDifferenceDays", value: String(evidence.dateDifferenceDays) });
  if (evidence.candidateTotal !== undefined) put({ field: "candidateTotal", value: String(evidence.candidateTotal) });
  for (const id of evidence.movementIds) {
    const status = movementStatusOf(run, id);
    if (status !== undefined) put({ movementId: id, field: "movementStatus", value: status });
  }
  return facts;
}

/** Money of an amount-valued reference fact: its currency and the Scale given by its canonical decimal text. */
function referenceMoney(reference: VerifiedFact): Money | undefined {
  if (reference.currency === undefined) return undefined;
  const point = reference.value.indexOf(".");
  const scale = point < 0 ? 0 : reference.value.length - point - 1;
  if (!isScale(scale)) return undefined;
  const digits = reference.value.replace(".", "");
  if (!/^-?\d+$/.test(digits)) return undefined;
  return { minorUnits: BigInt(digits), currency: reference.currency, scale };
}

function factMatches(fact: VerifiedFact, reference: VerifiedFact): boolean {
  if (reference.currency !== undefined) {
    const money = referenceMoney(reference);
    return money !== undefined && fact.currency === reference.currency && decimalEquals(fact.value, money);
  }
  return fact.currency === undefined && fact.value === reference.value;
}

/** Movement_Status of Evidence movements and Match_Status of Matches between Evidence movements. */
function heldStatuses(anomaly: Anomaly, run: ReconciliationResult): Set<string> {
  const ids = new Set(anomaly.evidence.movementIds);
  const held = new Set<string>();
  for (const id of ids) {
    const status = movementStatusOf(run, id);
    if (status !== undefined) held.add(status);
  }
  for (const match of run.matches) {
    if (ids.has(match.bankMovementId) && ids.has(match.ledgerMovementId)) held.add(match.status);
  }
  return held;
}

function namedStatuses(text: string): Set<string> {
  const named = new Set<string>();
  for (const { status, pattern } of [...EXACT_STATUS_PATTERNS, ...SPACED_STATUS_PATTERNS]) {
    if (pattern.test(text)) named.add(status);
  }
  return named;
}

function freeTexts(explanation: Explanation): string[] {
  return [explanation.summary, ...explanation.hypotheses.map((h) => h.text)];
}

const FACT_VOCABULARY: ReadonlySet<string> = new Set<string>([...MOVEMENT_FACT_FIELDS, ...EVIDENCE_FACT_FIELDS]);

/** `signedAmount` → `SIGNED_AMOUNT`; a field outside the fact vocabulary → `OTHER`, so no model text reaches the code. */
function upperSnake(name: string, vocabulary: ReadonlySet<string>): string {
  return vocabulary.has(name) ? name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase() : "OTHER";
}

/** Closed category of the first fact that fails: kind, scope and field name, never a value. */
function factDetail(kind: "UNKNOWN" | "CURRENCY" | "VALUE", fact: VerifiedFact): string {
  return `FACT_${kind}_${fact.movementId === undefined ? "EVIDENCE" : "MOVEMENT"}_${upperSnake(fact.field, FACT_VOCABULARY)}`;
}

/**
 * The first EVIDENCE_MISMATCH category, or undefined when the Explanation is consistent. Categories:
 * ANOMALY_TYPE_MISMATCH, RULE_ID_MISMATCH, FACT_UNKNOWN_<SCOPE>_<FIELD> (no reference fact),
 * FACT_CURRENCY_<SCOPE>_<FIELD> (currency missing, extra or different), FACT_VALUE_<SCOPE>_<FIELD>
 * and STATUS_NOT_HELD_<STATUS>. They name only vocabulary items, so they are safe to log.
 */
function evidenceMismatch(explanation: Explanation, anomaly: Anomaly, run: ReconciliationResult): string | undefined {
  if (explanation.anomalyType !== anomaly.type) return "ANOMALY_TYPE_MISMATCH";
  if (explanation.ruleId !== anomaly.evidence.ruleId) return "RULE_ID_MISMATCH";

  const references = referenceFacts(anomaly, run);
  for (const fact of explanation.verifiedFacts) {
    const reference = references.get(factKey(fact.movementId, fact.field));
    if (reference === undefined) return factDetail("UNKNOWN", fact);
    if (factMatches(fact, reference)) continue;
    return fact.currency !== reference.currency ? factDetail("CURRENCY", fact) : factDetail("VALUE", fact);
  }

  const held = heldStatuses(anomaly, run);
  for (const text of freeTexts(explanation)) {
    for (const status of namedStatuses(text)) if (!held.has(status)) return `STATUS_NOT_HELD_${status.toUpperCase()}`;
  }
  return undefined;
}

function evidenceConsistent(explanation: Explanation, anomaly: Anomaly, run: ReconciliationResult): boolean {
  return evidenceMismatch(explanation, anomaly, run) === undefined;
}

// ---------------------------------------------------------------- 5. amounts

/** Signed_Amounts of the Evidence, their absolute values and the Amount_Difference (Requirement 10.15). */
export function supportedAmounts(anomaly: Anomaly): Money[] {
  const fields = anomaly.evidence.comparedFields;
  const amounts: Money[] = [];
  for (const key of Object.keys(fields).sort()) {
    if (!key.endsWith("signedAmount.minorUnits")) continue;
    const prefix = key.slice(0, -".minorUnits".length);
    if (prefix !== "signedAmount" && !prefix.endsWith(".signedAmount")) continue;
    const money = moneyField(fields, prefix);
    if (money === undefined) continue;
    amounts.push(money, abs(money));
  }
  if (anomaly.evidence.amountDifference !== undefined) amounts.push(anomaly.evidence.amountDifference);
  return amounts;
}

const IDENTIFIER_SEGMENTS: ReadonlySet<string> = new Set(["movementId", "accountScopeId", "normalizedReference"]);

function amountContext(anomaly: Anomaly, supported: readonly Money[]): AmountContext {
  const { evidence } = anomaly;
  const exempt = new Set<string>([...evidence.movementIds, ...(evidence.candidateMovementIds ?? [])]);
  for (const [key, value] of Object.entries(evidence.comparedFields)) {
    if (typeof value !== "string" || value === "") continue;
    if (IDENTIFIER_SEGMENTS.has(key.slice(key.lastIndexOf(".") + 1))) exempt.add(value);
  }
  return { exemptWords: exempt, extraCodes: new Set(supported.map((m) => m.currency)) };
}

function amountsSupported(explanation: Explanation, anomaly: Anomaly): boolean {
  const supported = supportedAmounts(anomaly);
  const context = amountContext(anomaly, supported);
  const texts = [...freeTexts(explanation), ...explanation.verifiedFacts.map((f) => f.value)];
  return texts.every((text) => findMonetaryTokens(text, context).every((token) => isSupportedToken(token, supported)));
}

// ---------------------------------------------------------------- entry point

/**
 * Validates the raw text of an LLM response (`LlmResponse.text`) for one
 * Anomaly. Returns the Explanation stamped with `contractVersion` and
 * `stamp.source` (no `fallbackReason`), or the first failing
 * Fallback_Reason_Code in the order SCHEMA_INVALID, CITATION_INVALID,
 * REVIEW_ACTION_INVALID, EVIDENCE_MISMATCH, UNSUPPORTED_AMOUNT. A value that
 * is not a string is SCHEMA_INVALID. Pure; never throws.
 */
export function validateExplanation(
  responseText: unknown,
  anomaly: Anomaly,
  run: ReconciliationResult,
  stamp: ExplanationStamp,
): Result<Explanation, ExplanationRejectionCode> {
  const parsed = parseResponse(responseText, stamp);
  if (!parsed.ok) return parsed;
  const { explanation, recommendations } = parsed.value;

  if (!citationsValid(explanation, anomaly)) return err("CITATION_INVALID");
  if (!recommendations.every((r) => REVIEW_ACTION_SET.has(r))) return err("REVIEW_ACTION_INVALID");

  const complete = validate(ExplanationSchema, { ...explanation, recommendations });
  if (!complete.ok) return err("SCHEMA_INVALID"); // unreachable: every part was checked above
  const value = complete.value;

  if (!evidenceConsistent(value, anomaly, run)) return err("EVIDENCE_MISMATCH");
  if (!amountsSupported(value, anomaly)) return err("UNSUPPORTED_AMOUNT");
  return ok(value);
}

/**
 * Diagnostic companion of `validateExplanation` (FB-AI-FIX-02): undefined when the response is
 * accepted; otherwise the rejection code, or for EVIDENCE_MISMATCH the closed category of the first
 * failing check (see `evidenceMismatch`). The result is UPPER_SNAKE_CASE, at most 64 characters, and
 * holds no value from the response or the Evidence, so it can be logged. Pure; never throws.
 */
export function explanationRejectionDetail(
  responseText: unknown,
  anomaly: Anomaly,
  run: ReconciliationResult,
  stamp: ExplanationStamp,
): string | undefined {
  const result = validateExplanation(responseText, anomaly, run, stamp);
  if (result.ok) return undefined;
  if (result.error !== "EVIDENCE_MISMATCH") return result.error;
  const parsed = parseResponse(responseText, stamp);
  if (!parsed.ok) return result.error;
  return evidenceMismatch(parsed.value.explanation, anomaly, run) ?? result.error;
}
