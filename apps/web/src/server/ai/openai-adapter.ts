import "server-only";

import {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  LlmProviderError,
  EXPLANATION_RESPONSE_JSON_SCHEMA,
  EXPLANATION_RESPONSE_SCHEMA_NAME,
  MAX_AI_TIMEOUT_MS,
  PROMPT_VERSION,
  type LlmCallOptions,
  type LlmProvider,
} from "@fiscalbridge/anomaly-analysis";
import {
  LlmRequestSchema,
  LlmResponseSchema,
  MAX_LLM_OUTPUT_TOKENS,
  err,
  ok,
  validate,
  type LlmRequest,
  type LlmResponse,
  type Result,
} from "@fiscalbridge/financial-contracts";

/*
 * OpenAI_Compatible_Adapter (Requirements 1.3, 10.9, 10.17, 10.18, design §7).
 *
 * The only module of the repository allowed to talk to a generative model
 * (enforced by dependency-cruiser rule `llm-sdk-only-in-openai-adapter` and the
 * `llm/*` check of scripts/scan-forbidden-apis.mjs). It implements the
 * LLM_Provider Port of @fiscalbridge/anomaly-analysis on top of an
 * OpenAI-compatible chat completions HTTP API, using plain `fetch` (no vendor
 * SDK). Server-only: the `server-only` import makes a client bundle fail.
 *
 * Real AI stays disabled until the owner authorizes provider, model, API key
 * and budget. This module never decides that: the composition root (task 12.3)
 * reads AI_MODE, AI_REAL_PROVIDER_ENABLED and the Global_AI_Limits and only
 * then calls `readOpenAiCompatibleConfig` and `createOpenAiCompatibleProvider`.
 *
 * Configuration (Requirement 10.18): `readOpenAiCompatibleConfig` reads exactly
 * FISCALBRIDGE_LLM_BASE_URL, FISCALBRIDGE_LLM_MODEL, FISCALBRIDGE_LLM_API_KEY,
 * AI_TIMEOUT_MS, AI_MAX_OUTPUT_TOKENS, AI_REASONING_EFFORT and AI_RESPONSE_FORMAT from the env object it is given. No
 * generic vendor variable, credential file or CLI configuration is consulted,
 * and there is no default base URL: the endpoint comes only from
 * FISCALBRIDGE_LLM_BASE_URL. The base URL must be https; plain http is
 * accepted only for localhost, 127.0.0.1 and [::1] (local stub tests). URLs
 * with credentials, a query or a fragment are rejected.
 *
 * Request (Requirement 10.9): POST `<base>/chat/completions` with
 *   { model, messages: [system, user], max_completion_tokens, reasoning_effort,
 *     response_format, store: false, stream: false }
 * and nothing else: no `tools`, `tool_choice`, `functions`, `function_call`,
 * web search options or plugins, and no sampling parameter (`temperature`,
 * `top_p`). The shape follows the OpenAI reasoning models (checked against the
 * GPT-6 Luna model page and the Chat Completions reference, December 2026):
 *  - `max_completion_tokens` replaces the deprecated `max_tokens`, which those
 *    models reject. It bounds visible output AND reasoning tokens, so the
 *    billed output never exceeds min(request.maxOutputTokens, AI_MAX_OUTPUT_TOKENS).
 *  - `reasoning_effort` defaults to `none` (AI_REASONING_EFFORT): the model
 *    default is `medium`, and reasoning would spend the 800-token budget before
 *    any JSON is written. `default` omits the field, for a model that has no
 *    reasoning parameter; a model that rejects `none` needs `low` or higher.
 *  - Sampling parameters are left out: the GPT-6 family accepts them only with
 *    reasoning off, and determinism comes from the Explanation validator and
 *    the session cache, not from temperature.
 *  - `response_format` is strict `json_schema` (EXPLANATION_RESPONSE_JSON_SCHEMA)
 *    for PROMPT_VERSION, the form GPT-6 Luna lists as supported; any other
 *    prompt version uses `json_object`. Strict mode makes optional fields
 *    nullable, so null properties are dropped from the returned text.
 *    AI_RESPONSE_FORMAT=json_object is the owner's escape hatch: if the live API
 *    rejects some detail of the schema (an HTTP_400 on the first call), it sends
 *    JSON mode instead, and the Explanation validator alone checks the shape.
 *  - `store: false` keeps the exchange out of OpenAI stored completions.
 * Redirects
 * are refused (`redirect: "error"`) so the API key never follows a redirect
 * to another host; `cache: "no-store"` keeps the Next.js data cache out.
 *
 * Response: the body is read with a 256 KiB cap and must be valid UTF-8 JSON.
 * The adapter returns `choices[0].message.content` and the token usage,
 * validated with LlmResponseSchema. Tool calls, function calls, a refusal, or a
 * `finish_reason` of `length` or `content_filter` (a truncated or filtered
 * answer that was still billed) reject. The text is untrusted until the Explanation validator accepts it.
 *
 * Failures reject with LlmProviderError: PROVIDER_ABORTED when the caller's
 * signal or the adapter deadline aborts the call; PROVIDER_ERROR for an
 * invalid request, network error, non-2xx status, oversized or malformed body,
 * or an unusable completion. The error message is the code only; the API key,
 * prompt and response text never appear in errors, and this module logs
 * nothing (Requirement 16.2).
 *
 * Diagnostics (FB-AI-REAL-01): every failure is also reported to the optional
 * `onFailure` hook as one value of PROVIDER_FAILURE_REASONS: an HTTP status
 * class or one of a few fixed words. The hook never receives a body, a
 * message, a header or a value, so the composition root can log it without
 * risk, and the owner can tell a rejected parameter (HTTP_400) from a bad key
 * (HTTP_401) or a provider limit (HTTP_429). A hook that throws is ignored.
 *
 * Timeout interplay: the AI_Explainer owns the user-facing timeout. It aborts
 * the call through its signal after AI_TIMEOUT_MS and reports
 * PROVIDER_TIMEOUT; any rejection it sees first is reported as PROVIDER_ERROR.
 * The adapter's own deadline is a safety net for callers without a signal or a
 * provider call that outlives the explainer: it fires after AI_TIMEOUT_MS plus
 * a grace period (default 1,000 ms), so with the same AI_TIMEOUT_MS the
 * explainer's timer always fires first and the fallback code stays
 * PROVIDER_TIMEOUT. The adapter also races the call against the abort, so a
 * fetch that ignores the signal cannot keep the caller waiting.
 */

/** Provider identifier, part of the Explanation cache key (Requirement 10.10). */
export const OPENAI_COMPATIBLE_PROVIDER_ID = "openai-compatible";

/** Path appended to FISCALBRIDGE_LLM_BASE_URL. */
export const CHAT_COMPLETIONS_PATH = "/chat/completions";

/** Largest response body read from the provider, in bytes. */
export const MAX_RESPONSE_BYTES = 256 * 1024;

/** Extra time past AI_TIMEOUT_MS before the adapter's own deadline aborts the call. */
export const ADAPTER_TIMEOUT_GRACE_MS = 1_000;

/** Largest accepted grace period. */
const MAX_TIMEOUT_GRACE_MS = 60_000;

/** The only environment variables this module reads (Requirement 10.18). */
export const OPENAI_COMPATIBLE_ENV_KEYS = [
  "FISCALBRIDGE_LLM_BASE_URL",
  "FISCALBRIDGE_LLM_MODEL",
  "FISCALBRIDGE_LLM_API_KEY",
  "AI_TIMEOUT_MS",
  "AI_MAX_OUTPUT_TOKENS",
  "AI_REASONING_EFFORT",
  "AI_RESPONSE_FORMAT",
] as const;

/**
 * Values of AI_REASONING_EFFORT. Each is sent as `reasoning_effort`, except
 * `default`, which sends none and lets the model apply its own default.
 */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "default"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Values of AI_RESPONSE_FORMAT: strict Structured Outputs (default) or plain JSON mode. */
export const RESPONSE_FORMATS = ["json_schema", "json_object"] as const;
export type ResponseFormat = (typeof RESPONSE_FORMATS)[number];

/** Why a provider call failed. A closed set: an HTTP status class or a fixed word, never provider text. */
export const PROVIDER_FAILURE_REASONS = [
  "HTTP_400",
  "HTTP_401",
  "HTTP_403",
  "HTTP_404",
  "HTTP_429",
  "HTTP_5XX",
  "HTTP_OTHER",
  "NETWORK_ERROR",
  "BODY_INVALID",
  "OUTPUT_TRUNCATED",
  "OUTPUT_UNUSABLE",
  "ABORTED",
] as const;
export type ProviderFailureReason = (typeof PROVIDER_FAILURE_REASONS)[number];

/** Reasoning effort when AI_REASONING_EFFORT is unset: no reasoning tokens, so the output budget holds the answer. */
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "none";

export type OpenAiCompatibleConfigErrorCode =
  | "AI_REAL_PROVIDER_NOT_CONFIGURED"
  | "LLM_BASE_URL_INVALID"
  | "LLM_MODEL_INVALID"
  | "LLM_API_KEY_INVALID"
  | "AI_TIMEOUT_MS_INVALID"
  | "AI_MAX_OUTPUT_TOKENS_INVALID"
  | "AI_REASONING_EFFORT_INVALID"
  | "AI_RESPONSE_FORMAT_INVALID";

/** Validated adapter configuration. Holds the API key: never log or serialize it. */
export interface OpenAiCompatibleConfig {
  /** Normalized base URL without trailing slash, query or fragment. */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
  readonly reasoningEffort: ReasoningEffort;
  readonly responseFormat: ResponseFormat;
}

export interface OpenAiCompatibleProviderOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  /** AI_TIMEOUT_MS; default 15,000. */
  readonly timeoutMs?: number;
  /** AI_MAX_OUTPUT_TOKENS ceiling; default 800. */
  readonly maxOutputTokens?: number;
  /** AI_REASONING_EFFORT; default `none`. */
  readonly reasoningEffort?: ReasoningEffort;
  /** AI_RESPONSE_FORMAT; default `json_schema`. */
  readonly responseFormat?: ResponseFormat;
  /** Grace added to `timeoutMs` for the adapter's own deadline; default 1,000. */
  readonly timeoutGraceMs?: number;
  /** Injected fetch for tests; defaults to the global fetch at call time. */
  readonly fetchImpl?: typeof fetch;
  /** Told why each failed call failed (a closed reason, never provider text). Errors it throws are ignored. */
  readonly onFailure?: (reason: ProviderFailureReason) => void;
}

export type OpenAiCompatibleEnv = Readonly<Record<string, string | undefined>>;

const LOCAL_HTTP_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BASE_URL_LENGTH = 2_048;
/** Printable ASCII without spaces: safe in a JSON body and an HTTP header. */
const MODEL_PATTERN = /^[\x21-\x7E]{1,200}$/;
const API_KEY_PATTERN = /^[\x21-\x7E]{1,4096}$/;
const UNSIGNED_INTEGER = /^[0-9]{1,9}$/;

// ---------------------------------------------------------------- configuration

/** Normalized base URL, or undefined when not acceptable. */
function normalizeBaseUrl(raw: string): string | undefined {
  const text = raw.trim();
  if (text === "" || text.length > MAX_BASE_URL_LENGTH || /\s/.test(text)) return undefined;
  if (text.includes("?") || text.includes("#")) return undefined;
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.protocol === "http:") {
    if (!LOCAL_HTTP_HOSTNAMES.has(url.hostname)) return undefined;
  } else if (url.protocol !== "https:") {
    return undefined;
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

function isIntegerInRange(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Strict decimal integer from an env value; `fallback` when unset or blank. */
function readInteger(raw: string | undefined, fallback: number, max: number): number | undefined {
  if (raw === undefined || raw.trim() === "") return fallback;
  const text = raw.trim();
  if (!UNSIGNED_INTEGER.test(text)) return undefined;
  const value = Number(text);
  return isIntegerInRange(value, 1, max) ? value : undefined;
}

function present(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  return text === "" ? undefined : text;
}

function checkConfig(options: {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
  readonly reasoningEffort: string;
  readonly responseFormat: string;
}): Result<OpenAiCompatibleConfig, OpenAiCompatibleConfigErrorCode> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  if (baseUrl === undefined) return err("LLM_BASE_URL_INVALID");
  if (!MODEL_PATTERN.test(options.model)) return err("LLM_MODEL_INVALID");
  if (!API_KEY_PATTERN.test(options.apiKey)) return err("LLM_API_KEY_INVALID");
  if (!isIntegerInRange(options.timeoutMs, 1, MAX_AI_TIMEOUT_MS)) return err("AI_TIMEOUT_MS_INVALID");
  if (!isIntegerInRange(options.maxOutputTokens, 1, MAX_LLM_OUTPUT_TOKENS)) return err("AI_MAX_OUTPUT_TOKENS_INVALID");
  const reasoningEffort = REASONING_EFFORTS.find((effort) => effort === options.reasoningEffort);
  if (reasoningEffort === undefined) return err("AI_REASONING_EFFORT_INVALID");
  const responseFormat = RESPONSE_FORMATS.find((format) => format === options.responseFormat);
  if (responseFormat === undefined) return err("AI_RESPONSE_FORMAT_INVALID");
  return ok(
    Object.freeze({
      baseUrl,
      model: options.model,
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs,
      maxOutputTokens: options.maxOutputTokens,
      reasoningEffort,
      responseFormat,
    }),
  );
}

/**
 * Reads the adapter configuration from `env` (usually `process.env`, passed by
 * the composition root). Only the keys in OPENAI_COMPATIBLE_ENV_KEYS are read.
 * A missing or blank FISCALBRIDGE_LLM_* value yields
 * AI_REAL_PROVIDER_NOT_CONFIGURED; a present but unusable value yields the
 * specific *_INVALID code. AI_TIMEOUT_MS (1..300,000, default 15,000) and
 * AI_MAX_OUTPUT_TOKENS (1..8,192, default 800) must be plain decimal integers.
 * AI_REASONING_EFFORT is one of REASONING_EFFORTS, lower case, default `none`;
 * AI_RESPONSE_FORMAT is one of RESPONSE_FORMATS, default `json_schema`;
 * a blank value counts as unset.
 */
export function readOpenAiCompatibleConfig(
  env: OpenAiCompatibleEnv,
): Result<OpenAiCompatibleConfig, OpenAiCompatibleConfigErrorCode> {
  const baseUrl = present(env.FISCALBRIDGE_LLM_BASE_URL);
  const model = present(env.FISCALBRIDGE_LLM_MODEL);
  const apiKey = present(env.FISCALBRIDGE_LLM_API_KEY);
  const rawTimeout = env.AI_TIMEOUT_MS;
  const rawMaxTokens = env.AI_MAX_OUTPUT_TOKENS;
  const reasoningEffort = present(env.AI_REASONING_EFFORT) ?? DEFAULT_REASONING_EFFORT;
  const responseFormat = present(env.AI_RESPONSE_FORMAT) ?? "json_schema";
  if (baseUrl === undefined || model === undefined || apiKey === undefined) {
    return err("AI_REAL_PROVIDER_NOT_CONFIGURED");
  }
  const timeoutMs = readInteger(rawTimeout, DEFAULT_AI_TIMEOUT_MS, MAX_AI_TIMEOUT_MS);
  if (timeoutMs === undefined) return err("AI_TIMEOUT_MS_INVALID");
  const maxOutputTokens = readInteger(rawMaxTokens, DEFAULT_MAX_OUTPUT_TOKENS, MAX_LLM_OUTPUT_TOKENS);
  if (maxOutputTokens === undefined) return err("AI_MAX_OUTPUT_TOKENS_INVALID");
  return checkConfig({ baseUrl, model, apiKey, timeoutMs, maxOutputTokens, reasoningEffort, responseFormat });
}

// ---------------------------------------------------------------- response handling

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is not needed; a failed cancel changes nothing.
  }
}

/** Body text read with a byte cap; undefined when too large or not valid UTF-8. */
async function readCappedText(response: Response, cap: number): Promise<string | undefined> {
  const declared = response.headers.get("content-length");
  if (declared !== null && UNSIGNED_INTEGER.test(declared) && Number(declared) > cap) {
    await discardBody(response);
    return undefined;
  }
  const body = response.body;
  if (body === null) return undefined;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > cap) {
      try {
        await reader.cancel();
      } catch {
        // Already failing closed.
      }
      return undefined;
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The reason reported for a non-2xx status. */
function statusReason(status: number): ProviderFailureReason {
  switch (status) {
    case 400:
      return "HTTP_400";
    case 401:
      return "HTTP_401";
    case 403:
      return "HTTP_403";
    case 404:
      return "HTTP_404";
    case 429:
      return "HTTP_429";
    default:
      return status >= 500 && status <= 599 ? "HTTP_5XX" : "HTTP_OTHER";
  }
}

/** `value` without null-valued object properties, at every depth. Array items are kept as they are. */
function withoutNullProperties(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNullProperties);
  if (isRecord(value)) {
    const kept: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (child !== null) kept[key] = withoutNullProperties(child);
    }
    return kept;
  }
  return value;
}

/**
 * Strict structured outputs send every optional property as null. The Explanation contract has no
 * null, so those properties are dropped. Text that is not JSON is returned unchanged: the
 * Explanation validator rejects it.
 */
function dropNullProperties(text: string): string {
  try {
    return JSON.stringify(withoutNullProperties(JSON.parse(text)));
  } catch {
    return text;
  }
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** LlmResponse from a chat completions body, or the reason it cannot be used. */
function readCompletion(body: unknown): Result<LlmResponse, "OUTPUT_TRUNCATED" | "OUTPUT_UNUSABLE"> {
  if (!isRecord(body) || !Array.isArray(body.choices)) return err("OUTPUT_UNUSABLE");
  const choice: unknown = body.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) return err("OUTPUT_UNUSABLE");
  const { message } = choice;
  const finish = choice.finish_reason;
  if (finish === "length") return err("OUTPUT_TRUNCATED");
  if (finish === "tool_calls" || finish === "function_call" || finish === "content_filter") return err("OUTPUT_UNUSABLE");
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return err("OUTPUT_UNUSABLE");
  if (message.function_call !== undefined && message.function_call !== null) return err("OUTPUT_UNUSABLE");
  if (typeof message.refusal === "string" && message.refusal.trim() !== "") return err("OUTPUT_UNUSABLE");
  if (typeof message.content !== "string") return err("OUTPUT_UNUSABLE");

  let usage: LlmResponse["usage"];
  if (isRecord(body.usage)) {
    const inputTokens = tokenCount(body.usage.prompt_tokens);
    const outputTokens = tokenCount(body.usage.completion_tokens);
    if (inputTokens !== undefined && outputTokens !== undefined) usage = { inputTokens, outputTokens };
  }
  const checked = validate(LlmResponseSchema, usage === undefined ? { text: message.content } : { text: message.content, usage });
  return checked.ok ? ok(checked.value) : err("OUTPUT_UNUSABLE");
}

// ---------------------------------------------------------------- provider

/**
 * Creates the OpenAI_Compatible_Adapter (id `openai-compatible`). Throws a
 * TypeError whose message is the configuration error code when the options are
 * unusable: a programmer error at the composition root, caught at startup.
 * The API key stays in this closure and is not a property of the provider.
 */
export function createOpenAiCompatibleProvider(options: OpenAiCompatibleProviderOptions): LlmProvider {
  const checked = checkConfig({
    baseUrl: options.baseUrl,
    model: options.model,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS,
    maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    reasoningEffort: options.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
    responseFormat: options.responseFormat ?? "json_schema",
  });
  if (!checked.ok) throw new TypeError(checked.error);
  const graceMs = options.timeoutGraceMs ?? ADAPTER_TIMEOUT_GRACE_MS;
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > MAX_TIMEOUT_GRACE_MS) {
    throw new TypeError("AI_TIMEOUT_MS_INVALID");
  }
  const { baseUrl, model, apiKey, timeoutMs, maxOutputTokens, reasoningEffort, responseFormat } = checked.value;
  const endpoint = `${baseUrl}${CHAT_COMPLETIONS_PATH}`;
  const deadlineMs = timeoutMs + graceMs;
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const onFailure = options.onFailure;

  /** Reports `reason` to the hook (whose errors are ignored) and returns the error to throw. */
  function failed(reason: ProviderFailureReason): LlmProviderError {
    try {
      onFailure?.(reason);
    } catch {
      // Diagnostics must never change the outcome of the call.
    }
    return new LlmProviderError(reason === "ABORTED" ? "PROVIDER_ABORTED" : "PROVIDER_ERROR");
  }

  async function send(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
    const structured = responseFormat === "json_schema" && request.promptVersion === PROMPT_VERSION;
    const payload = {
      model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      max_completion_tokens: Math.min(request.maxOutputTokens, maxOutputTokens),
      ...(reasoningEffort === "default" ? {} : { reasoning_effort: reasoningEffort }),
      response_format: structured
        ? { type: "json_schema", json_schema: { name: EXPLANATION_RESPONSE_SCHEMA_NAME, strict: true, schema: EXPLANATION_RESPONSE_JSON_SCHEMA } }
        : { type: "json_object" },
      store: false,
      stream: false,
    };
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      await discardBody(response);
      throw failed(statusReason(response.status));
    }
    const text = await readCappedText(response, MAX_RESPONSE_BYTES);
    if (text === undefined) throw failed("BODY_INVALID");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw failed("BODY_INVALID");
    }
    const completion = readCompletion(body);
    if (!completion.ok) throw failed(completion.error);
    return structured ? { ...completion.value, text: dropNullProperties(completion.value.text) } : completion.value;
  }

  async function complete(request: LlmRequest, callOptions?: LlmCallOptions): Promise<LlmResponse> {
    const checkedRequest = validate(LlmRequestSchema, request);
    if (!checkedRequest.ok) throw new LlmProviderError("PROVIDER_ERROR");
    const callerSignal = callOptions?.signal;
    if (callerSignal?.aborted === true) throw failed("ABORTED");

    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => {
          reject(new LlmProviderError("PROVIDER_ABORTED"));
        },
        { once: true },
      );
    });
    callerSignal?.addEventListener("abort", abort, { once: true });
    const deadline = setTimeout(abort, deadlineMs);
    try {
      return await Promise.race([send(checkedRequest.value, controller.signal), aborted]);
    } catch (error) {
      if (controller.signal.aborted) throw failed("ABORTED");
      if (error instanceof LlmProviderError) throw error;
      throw failed("NETWORK_ERROR");
    } finally {
      clearTimeout(deadline);
      callerSignal?.removeEventListener("abort", abort);
    }
  }

  return Object.freeze({ id: OPENAI_COMPATIBLE_PROVIDER_ID, model, complete });
}
