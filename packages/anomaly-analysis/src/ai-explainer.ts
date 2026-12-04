import {
  DemoSessionIdSchema,
  ExplanationCacheKeySchema,
  ExplanationRecordSchema,
  LlmResponseSchema,
  MAX_LLM_OUTPUT_TOKENS,
  canonicalJson,
  err,
  evidenceHash,
  isUtcTimestamp,
  ok,
  validate,
  type Anomaly,
  type DemoSessionId,
  type Explanation,
  type ExplanationCacheKey,
  type ExplanationRecord,
  type FallbackReasonCode,
  type LlmRequest,
  type ReconciliationResult,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { explainDeterministic } from "./deterministic.js";
import type { AiClockPort, GlobalAiLimiter, GlobalAiReservation } from "./global-ai-limits.js";
import { LlmProviderError, type LlmAbortSignal, type LlmProvider } from "./llm-port.js";
import { MOCK_PROVIDER_ID } from "./mock-provider.js";
import { DEFAULT_MAX_OUTPUT_TOKENS, PROMPT_VERSION, buildExplanationPrompt, type ExplanationResponseBody, type PromptErrorCode } from "./prompt.js";
import { explanationRejectionDetail, validateExplanation } from "./validate-explanation.js";

/*
 * AI_Explainer (Requirements 10.2, 10.6, 10.7, 10.8, 10.10, 10.11, 10.20,
 * design §7, financial invariant 10).
 *
 * `explain` always resolves to an Explanation: either a validated generative
 * Explanation (source `AI` or `Simulated_AI`, as configured) or the
 * deterministic Explanation of `explainDeterministic`, with a
 * Fallback_Reason_Code when a generative response was discarded or not
 * requested because of a limit. It never changes the Anomaly, the
 * Reconciliation_Result, a Match_Status, an amount or a movement: it only reads
 * them (Requirement 10.8). It never logs or stores prompts or response text;
 * only validated Explanations reach the cache (Requirement 16.2).
 *
 * Pipeline, in order (first applicable step wins):
 *  1. Session ID check (DemoSessionIdSchema). Invalid → deterministic, no
 *     fallback reason, outcome SESSION_ID_INVALID. Not a limit; the
 *     application use case rejects such requests before calling.
 *  2. Evidence_Hash of the Anomaly Evidence. Contract-invalid Evidence →
 *     deterministic, outcome EVIDENCE_INVALID.
 *  2b. Data policy (FB-AI-REAL-01), source `AI` only: the request leaves the
 *     process, so the caller must state `syntheticDataAuthorized: true` for
 *     this run. Anything else (absent, false) → deterministic with
 *     AI_DATA_NOT_AUTHORIZED, before the cache, the limits and the quota are
 *     touched and with no provider call. The Mock_LLM_Provider (source
 *     `Simulated_AI`) sends nothing out and is not gated.
 *  3. Cache lookup (Requirement 10.10) by Demo_Session ID plus the key
 *     { evidenceHash, provider: provider.id, model: provider.model,
 *     promptVersion: PROMPT_VERSION }. The session ID is passed separately on
 *     every Port call, so one session never reads another's entry. A hit never
 *     calls the provider and consumes no quota. The cached Explanation is
 *     re-checked with the same validator against the CURRENT
 *     Reconciliation_Result, because Movement_Status values change after
 *     approve, reject or reverse while the Evidence (and so the key) does not:
 *       - still valid → the cached Explanation, outcome CACHE_HIT;
 *       - no longer valid → deterministic with the validator's code
 *         (EVIDENCE_MISMATCH in practice), outcome CACHE_STALE, still without
 *         a provider call.
 *     A record that breaks ExplanationRecordSchema, has another key, another
 *     source or a fallback reason is ignored (treated as a miss).
 *  4. Prompt build (pure). Failure → deterministic, no fallback reason,
 *     outcome = the PromptErrorCode. For contract-valid Evidence it does not
 *     fail (prompt.ts bounds the size).
 *  4b. Input budget (FB-AI-REAL-01): `estimateInputTokens(request)` above
 *     `maxInputTokens` (default 3,000, AI_MAX_INPUT_TOKENS) → deterministic
 *     with AI_INPUT_TOO_LARGE, before the limits and the quota are touched and
 *     with no provider call. The estimate is the one the global reservation
 *     uses, characters divided by 3, so it errs high.
 *  5. Global_AI_Limits (Requirement 10.20), checked BEFORE the session quota
 *     so that a globally refused request consumes none of the session's 20
 *     calls: `tryReserve(estimate)` → AI_GLOBAL_LIMIT_REACHED. Required when
 *     source is `AI`; optional for `Simulated_AI` (the requirement limits real
 *     calls only).
 *  6. Session quota (Requirement 10.11) via `reserveProviderCall(session,
 *     sessionQuota)` (default 20). AI_QUOTA_EXCEEDED → deterministic with that
 *     code; SESSION_NOT_FOUND → deterministic, no fallback reason, outcome
 *     SESSION_NOT_FOUND. Either way the global reservation is cancelled.
 *  7. Provider call with an abort signal and a timer (default 15,000 ms,
 *     `AI_TIMEOUT_MS`). Timer first → the signal is aborted and the result is
 *     PROVIDER_TIMEOUT; rejection or synchronous throw → PROVIDER_ERROR
 *     (Requirement 10.7). A resolved value that breaks LlmResponseSchema →
 *     SCHEMA_INVALID (Requirement 3.6).
 *  8. `validateExplanation` → its rejection code (SCHEMA_INVALID,
 *     CITATION_INVALID, REVIEW_ACTION_INVALID, EVIDENCE_MISMATCH,
 *     UNSUPPORTED_AMOUNT) as fallback reason (Requirements 10.6, 10.14, 10.15).
 *  9. Success → cache put (record createdAt from the clock), outcome
 *     AI_ACCEPTED. A refused put (capacity) does not change the returned
 *     Explanation.
 *
 * Fallback Explanations are never cached: a transient timeout must not stick.
 *
 * Token accounting for Global_AI_Limits: the reservation counts an estimate of
 * ceil((system + user characters) / 3) + maxOutputTokens, deliberately above
 * the usual ~4 characters per token of the ASCII prompt. When the provider
 * settles with reported usage, the estimate is replaced by
 * inputTokens + outputTokens; without usage the estimate stays counted.
 *
 * Concurrency slot: released when the provider promise settles, not when the
 * timer fires, so a call that is still running after its timeout keeps
 * counting toward AI_GLOBAL_MAX_CONCURRENT. A provider that ignores the abort
 * signal and never settles keeps its slot; this fails closed (fewer AI calls,
 * never more).
 *
 * Port rejections (cache, quota) are unexpected failures and propagate; the
 * global reservation is cancelled or finished on every path.
 */

/** Default provider timeout (`AI_TIMEOUT_MS`, Requirement 10.7). */
export const DEFAULT_AI_TIMEOUT_MS = 15_000;
/** Largest accepted timeout. */
export const MAX_AI_TIMEOUT_MS = 300_000;
/** LLM_Provider calls allowed per Demo_Session (Requirement 10.11). */
export const DEFAULT_SESSION_PROVIDER_CALLS = 20;
/** Largest estimated input (system + user message) sent to a provider, in tokens (`AI_MAX_INPUT_TOKENS`). */
export const DEFAULT_MAX_INPUT_TOKENS = 3_000;
/** Largest accepted input budget: the Port limits (16,000 + 64,000 characters) fit in 27,000 estimated tokens. */
export const MAX_AI_INPUT_TOKENS = 27_000;

/** Timer used for the provider timeout; injected so tests are deterministic. */
export interface AiTimerPort {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Session-scoped Explanation cache. Structurally a subset of the
 * Application_Layer `ExplanationRepo`, which satisfies it unchanged.
 */
export interface ExplanationCachePort {
  get(sessionId: DemoSessionId, key: ExplanationCacheKey): Promise<ExplanationRecord | undefined>;
  put(sessionId: DemoSessionId, record: ExplanationRecord): Promise<Result<void, string>>;
}

export type ProviderCallQuotaErrorCode = "AI_QUOTA_EXCEEDED" | "SESSION_NOT_FOUND";

/**
 * Per-session LLM call counter. Structurally a subset of the Application_Layer
 * `ExplanationRepo`, which satisfies it unchanged.
 */
export interface ProviderCallQuotaPort {
  reserveProviderCall(
    sessionId: DemoSessionId,
    maxCallsPerSession: number,
  ): Promise<Result<{ readonly callsUsed: number }, ProviderCallQuotaErrorCode>>;
}

export type AiExplanationSource = "AI" | "Simulated_AI";

export interface AiExplainerOptions {
  readonly provider: LlmProvider;
  /** `AI` for the OpenAI_Compatible_Adapter, `Simulated_AI` for the Mock_LLM_Provider. */
  readonly source: AiExplanationSource;
  readonly clock: AiClockPort;
  readonly timer: AiTimerPort;
  readonly cache: ExplanationCachePort;
  readonly quota: ProviderCallQuotaPort;
  /** Process-wide Global_AI_Limits; required when `source` is `AI`. */
  readonly globalLimiter?: GlobalAiLimiter;
  /** Provider timeout in ms, 1..MAX_AI_TIMEOUT_MS. Default DEFAULT_AI_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** Output-token budget passed to the prompt. Default DEFAULT_MAX_OUTPUT_TOKENS. */
  readonly maxOutputTokens?: number;
  /** Provider calls per session, ≥ 1. Default DEFAULT_SESSION_PROVIDER_CALLS. */
  readonly sessionQuota?: number;
  /** Largest estimated input in tokens, 1..MAX_AI_INPUT_TOKENS. Default DEFAULT_MAX_INPUT_TOKENS. */
  readonly maxInputTokens?: number;
  /**
   * Told why a provider response was rejected: `explanationRejectionDetail`, a closed UPPER_SNAKE
   * category without any value (FB-AI-FIX-02). Errors it throws are ignored.
   */
  readonly onRejection?: (detail: string) => void;
}

/** What the caller knows about the data of the run being explained. */
export interface AiExplainContext {
  /**
   * True only when every input of the run is authorized synthetic demo data, so it may leave the
   * process. Required for source `AI`; absent or false means the data stays local.
   */
  readonly syntheticDataAuthorized?: boolean;
}

export type AiExplainerConfigErrorCode = "AI_EXPLAINER_CONFIG_INVALID";

/** What happened, for the audit outcome code (Requirement 16.1). Never contains prompt or response text. */
export type AiExplainOutcomeCode =
  | "AI_ACCEPTED"
  | "CACHE_HIT"
  | "CACHE_STALE"
  | "SESSION_ID_INVALID"
  | "SESSION_NOT_FOUND"
  | "EVIDENCE_INVALID"
  | PromptErrorCode
  | FallbackReasonCode;

export interface AiExplainOutcome {
  readonly explanation: Explanation;
  readonly code: AiExplainOutcomeCode;
  /** True when `LlmProvider.complete` was invoked for this request. */
  readonly providerCalled: boolean;
}

export interface AiExplainer {
  explain(sessionId: DemoSessionId, anomaly: Anomaly, run: ReconciliationResult, context?: AiExplainContext): Promise<Explanation>;
  explainWithOutcome(sessionId: DemoSessionId, anomaly: Anomaly, run: ReconciliationResult, context?: AiExplainContext): Promise<AiExplainOutcome>;
}

type CallOutcome =
  | { readonly kind: "response"; readonly text: string }
  | { readonly kind: "invalid_response" }
  | { readonly kind: "error" }
  | { readonly kind: "timeout" };

const ZERO_HASH = "0".repeat(64);

function isPositiveInteger(value: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= max;
}

/** Minimal abort controller; its signal satisfies LlmAbortSignal (no DOM or Node.js types needed). */
function createAbortController(): { readonly signal: LlmAbortSignal; abort(): void } {
  let aborted = false;
  const listeners = new Set<() => void>();
  const signal: LlmAbortSignal = {
    get aborted() {
      return aborted;
    },
    addEventListener(_type: "abort", listener: () => void): void {
      if (!aborted) listeners.add(listener);
    },
    removeEventListener(_type: "abort", listener: () => void): void {
      listeners.delete(listener);
    },
  };
  return {
    signal,
    abort(): void {
      if (aborted) return;
      aborted = true;
      const pending = [...listeners];
      listeners.clear();
      for (const listener of pending) {
        try {
          listener();
        } catch {
          // A failing listener must not prevent the timeout fallback.
        }
      }
    },
  };
}

/** Estimated input tokens of a request: characters divided by 3, rounded up (above the usual ~4 per token). */
export function estimateInputTokens(request: LlmRequest): number {
  return Math.ceil((request.system.length + request.user.length) / 3);
}

/** Token estimate reserved against AI_GLOBAL_DAILY_TOKENS before the call. */
export function estimateRequestTokens(request: LlmRequest): number {
  return estimateInputTokens(request) + request.maxOutputTokens;
}

/** The response body the model would have sent for an accepted Explanation (for cache re-validation). */
function responseBodyOf(explanation: Explanation): ExplanationResponseBody {
  return {
    anomalyType: explanation.anomalyType,
    ...(explanation.ruleId === undefined ? {} : { ruleId: explanation.ruleId }),
    summary: explanation.summary,
    verifiedFacts: explanation.verifiedFacts,
    hypotheses: explanation.hypotheses,
    recommendations: explanation.recommendations,
    uncertainty: explanation.uncertainty,
    citedMovementIds: explanation.citedMovementIds,
  };
}

function sameKey(a: ExplanationCacheKey, b: ExplanationCacheKey): boolean {
  return a.evidenceHash === b.evidenceHash && a.provider === b.provider && a.model === b.model && a.promptVersion === b.promptVersion;
}

/**
 * Creates an AI_Explainer. Returns AI_EXPLAINER_CONFIG_INVALID when a numeric
 * option is out of range, the provider id or model cannot form a cache key,
 * `source` is `AI` without a global limiter, or the Mock_LLM_Provider is not
 * labelled `Simulated_AI`.
 */
export function createAiExplainer(options: AiExplainerOptions): Result<AiExplainer, AiExplainerConfigErrorCode> {
  const { provider, source, clock, timer, cache, quota, globalLimiter, onRejection } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const sessionQuota = options.sessionQuota ?? DEFAULT_SESSION_PROVIDER_CALLS;
  const maxInputTokens = options.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS;
  if (!isPositiveInteger(timeoutMs, MAX_AI_TIMEOUT_MS)) return err("AI_EXPLAINER_CONFIG_INVALID");
  if (!isPositiveInteger(maxInputTokens, MAX_AI_INPUT_TOKENS)) return err("AI_EXPLAINER_CONFIG_INVALID");
  if (!isPositiveInteger(sessionQuota, Number.MAX_SAFE_INTEGER)) return err("AI_EXPLAINER_CONFIG_INVALID");
  if ((source as string) !== "AI" && (source as string) !== "Simulated_AI") return err("AI_EXPLAINER_CONFIG_INVALID");
  if (source === "AI" && globalLimiter === undefined) return err("AI_EXPLAINER_CONFIG_INVALID");
  if (provider.id === MOCK_PROVIDER_ID && source !== "Simulated_AI") return err("AI_EXPLAINER_CONFIG_INVALID");
  const keyProbe = { evidenceHash: ZERO_HASH, provider: provider.id, model: provider.model, promptVersion: PROMPT_VERSION };
  if (!validate(ExplanationCacheKeySchema, keyProbe).ok) return err("AI_EXPLAINER_CONFIG_INVALID");
  if (!isPositiveInteger(maxOutputTokens, MAX_LLM_OUTPUT_TOKENS)) return err("AI_EXPLAINER_CONFIG_INVALID");

  function deterministic(anomaly: Anomaly, run: ReconciliationResult, reason?: FallbackReasonCode): Explanation {
    const base = explainDeterministic(anomaly, run);
    return reason === undefined ? base : { ...base, fallbackReason: reason };
  }

  /** A usable cached record for `key`, or undefined (treated as a miss). */
  function usableRecord(record: ExplanationRecord, key: ExplanationCacheKey): Explanation | undefined {
    const checked = validate(ExplanationRecordSchema, record);
    if (!checked.ok) return undefined;
    const { explanation } = checked.value;
    if (!sameKey(checked.value.key, key) || explanation.source !== source || explanation.fallbackReason !== undefined) return undefined;
    return explanation;
  }

  async function callProvider(request: LlmRequest, reservation: GlobalAiReservation | undefined): Promise<CallOutcome> {
    const controller = createAbortController();
    let started: Promise<unknown>;
    try {
      started = Promise.resolve(provider.complete(request, { signal: controller.signal }));
    } catch {
      started = Promise.reject(new LlmProviderError("PROVIDER_ERROR"));
    }
    const settled: Promise<CallOutcome> = started.then(
      (raw): CallOutcome => {
        const response = validate(LlmResponseSchema, raw);
        if (!response.ok) {
          reservation?.finish();
          return { kind: "invalid_response" };
        }
        reservation?.finish(response.value.usage);
        return { kind: "response", text: response.value.text };
      },
      (): CallOutcome => {
        reservation?.finish();
        return { kind: "error" };
      },
    );
    let handle: unknown;
    const timedOut = new Promise<CallOutcome>((resolve) => {
      handle = timer.setTimeout(() => {
        resolve({ kind: "timeout" });
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([settled, timedOut]);
    } finally {
      timer.clearTimeout(handle);
    }
  }

  async function explainWithOutcome(
    sessionId: DemoSessionId,
    anomaly: Anomaly,
    run: ReconciliationResult,
    context?: AiExplainContext,
  ): Promise<AiExplainOutcome> {
    const fallback = (code: AiExplainOutcomeCode, reason?: FallbackReasonCode, providerCalled = false): AiExplainOutcome => ({
      explanation: deterministic(anomaly, run, reason),
      code,
      providerCalled,
    });

    const session = validate(DemoSessionIdSchema, sessionId);
    if (!session.ok) return fallback("SESSION_ID_INVALID");
    const sid = session.value;

    const hash = evidenceHash(anomaly.evidence);
    if (!hash.ok) return fallback("EVIDENCE_INVALID");
    const key: ExplanationCacheKey = { evidenceHash: hash.value, provider: provider.id, model: provider.model, promptVersion: PROMPT_VERSION };

    // ---- 2b. data policy: only authorized synthetic data may leave the process
    if (source === "AI" && context?.syntheticDataAuthorized !== true) return fallback("AI_DATA_NOT_AUTHORIZED", "AI_DATA_NOT_AUTHORIZED");

    // ---- 3. cache
    const record = await cache.get(sid, key);
    const cached = record === undefined ? undefined : usableRecord(record, key);
    if (cached !== undefined) {
      const body = canonicalJson(responseBodyOf(cached));
      const recheck = body.ok ? validateExplanation(body.value, anomaly, run, { source }) : err("SCHEMA_INVALID" as const);
      if (recheck.ok) return { explanation: cached, code: "CACHE_HIT", providerCalled: false };
      return fallback("CACHE_STALE", recheck.error);
    }

    // ---- 4. prompt
    const prompt = buildExplanationPrompt(anomaly, run, { maxOutputTokens });
    if (!prompt.ok) return fallback(prompt.error);
    const request = prompt.value;

    // ---- 4b. input budget
    if (estimateInputTokens(request) > maxInputTokens) return fallback("AI_INPUT_TOO_LARGE", "AI_INPUT_TOO_LARGE");

    // ---- 5. global limits, before the session quota
    let reservation: GlobalAiReservation | undefined;
    if (globalLimiter !== undefined) {
      const admitted = globalLimiter.tryReserve(estimateRequestTokens(request));
      if (!admitted.ok) return fallback("AI_GLOBAL_LIMIT_REACHED", "AI_GLOBAL_LIMIT_REACHED");
      reservation = admitted.value;
    }

    // ---- 6. session quota
    let reserved: Result<{ readonly callsUsed: number }, ProviderCallQuotaErrorCode>;
    try {
      reserved = await quota.reserveProviderCall(sid, sessionQuota);
    } catch (cause) {
      reservation?.cancel();
      throw cause;
    }
    if (!reserved.ok) {
      reservation?.cancel();
      return reserved.error === "AI_QUOTA_EXCEEDED" ? fallback("AI_QUOTA_EXCEEDED", "AI_QUOTA_EXCEEDED") : fallback("SESSION_NOT_FOUND");
    }

    // ---- 7. provider call
    const call = await callProvider(request, reservation);
    switch (call.kind) {
      case "timeout":
        return fallback("PROVIDER_TIMEOUT", "PROVIDER_TIMEOUT", true);
      case "error":
        return fallback("PROVIDER_ERROR", "PROVIDER_ERROR", true);
      case "invalid_response":
        return fallback("SCHEMA_INVALID", "SCHEMA_INVALID", true);
      case "response":
        break;
    }

    // ---- 8. validation
    const accepted = validateExplanation(call.text, anomaly, run, { source });
    if (!accepted.ok) {
      if (onRejection !== undefined) {
        try {
          onRejection(explanationRejectionDetail(call.text, anomaly, run, { source }) ?? accepted.error);
        } catch {
          // Diagnostics must never change the outcome.
        }
      }
      return fallback(accepted.error, accepted.error, true);
    }

    // ---- 9. cache put (validated Explanations only)
    const createdAt = clock.nowUtc();
    if (isUtcTimestamp(createdAt)) {
      await cache.put(sid, { key, explanation: accepted.value, createdAt });
    }
    return { explanation: accepted.value, code: "AI_ACCEPTED", providerCalled: true };
  }

  return ok({
    explainWithOutcome,
    async explain(sessionId: DemoSessionId, anomaly: Anomaly, run: ReconciliationResult, context?: AiExplainContext): Promise<Explanation> {
      return (await explainWithOutcome(sessionId, anomaly, run, context)).explanation;
    },
  });
}
