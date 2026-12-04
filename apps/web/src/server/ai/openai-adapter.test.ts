import {
  EXPLANATION_RESPONSE_JSON_SCHEMA,
  EXPLANATION_RESPONSE_SCHEMA_NAME,
  isLlmProviderError,
  type LlmProvider,
} from "@fiscalbridge/anomaly-analysis";
import type { LlmRequest } from "@fiscalbridge/financial-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  ADAPTER_TIMEOUT_GRACE_MS,
  MAX_RESPONSE_BYTES,
  OPENAI_COMPATIBLE_ENV_KEYS,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  REASONING_EFFORTS,
  RESPONSE_FORMATS,
  createOpenAiCompatibleProvider,
  readOpenAiCompatibleConfig,
  type OpenAiCompatibleProviderOptions,
} from "./openai-adapter";

/*
 * Unit tests of the OpenAI_Compatible_Adapter with an injected fetch fake.
 * No test opens a network connection: every call goes to `fetchImpl`. The
 * local HTTP stub test with a non-local connection guard is task 12.4.
 * `.invalid` hosts (RFC 2606) can never resolve, as a second line of defence.
 */

const BASE = "https://llm.example.invalid/v1";
const API_KEY = "fb-test-key-0001";
const MODEL = "demo-model-1";

const request: LlmRequest = {
  promptVersion: "explain-v1",
  system: "System instructions.",
  user: "User prompt with <<UNTRUSTED>> data.",
  maxOutputTokens: 800,
  responseFormat: "json",
};

const MODEL_TEXT = '{"summary":"ok"}';

type FetchArgs = Parameters<typeof fetch>;

function completionBody(message: Record<string, unknown> = { role: "assistant", content: MODEL_TEXT }, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "cmpl-1",
    object: "chat.completion",
    choices: [{ index: 0, message, finish_reason: "stop" }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    ...extra,
  });
}

function jsonResponse(body: BodyInit, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

function fakeFetch(respond: (...args: FetchArgs) => Promise<Response>) {
  return vi.fn<typeof fetch>(respond);
}

function provider(fetchImpl: typeof fetch, overrides: Partial<OpenAiCompatibleProviderOptions> = {}): LlmProvider {
  return createOpenAiCompatibleProvider({ baseUrl: BASE, model: MODEL, apiKey: API_KEY, fetchImpl, ...overrides });
}

/** Fetch fake that never settles until its signal aborts, then rejects like real fetch. */
function hangingFetch() {
  return fakeFetch((_input, init) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function expectProviderError(promise: Promise<unknown>, code: "PROVIDER_ERROR" | "PROVIDER_ABORTED"): Promise<void> {
  const error = await rejectionOf(promise);
  expect(isLlmProviderError(error)).toBe(true);
  expect(error).toMatchObject({ code, message: code });
}

function sentInit(fetchImpl: ReturnType<typeof fakeFetch>): RequestInit {
  const call = fetchImpl.mock.calls[0];
  if (call === undefined) throw new Error("fetch was not called");
  return call[1] ?? {};
}

function sentBody(fetchImpl: ReturnType<typeof fakeFetch>): Record<string, unknown> {
  const body = sentInit(fetchImpl).body;
  if (typeof body !== "string") throw new Error("body is not a string");
  return JSON.parse(body) as Record<string, unknown>;
}

describe("OpenAI_Compatible_Adapter request", () => {
  // GPT-6 Luna is a reasoning model: Chat Completions rejects `max_tokens` for those models and the
  // GPT-6 family accepts sampling parameters only with reasoning switched off. `max_completion_tokens`
  // is the one cap that also bounds reasoning tokens, so the billed output stays within the budget.
  it("posts one chat completion for a reasoning model: max_completion_tokens, reasoning_effort, strict JSON schema, no sampling, no tools", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl).complete(request);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${BASE}/chat/completions`);
    expect(sentBody(fetchImpl)).toEqual({
      model: MODEL,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      max_completion_tokens: 800,
      reasoning_effort: "none",
      response_format: {
        type: "json_schema",
        json_schema: { name: EXPLANATION_RESPONSE_SCHEMA_NAME, strict: true, schema: EXPLANATION_RESPONSE_JSON_SCHEMA },
      },
      store: false,
      stream: false,
    });
    const body = sentBody(fetchImpl);
    for (const key of [
      "max_tokens",
      "temperature",
      "top_p",
      "logprobs",
      "n",
      "tools",
      "tool_choice",
      "functions",
      "function_call",
      "parallel_tool_calls",
      "web_search_options",
      "plugins",
    ]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it("sends JSON mode instead of the strict schema when AI_RESPONSE_FORMAT is json_object, and still drops no property", async () => {
    const withNull = JSON.stringify({ summary: "s", ruleId: null });
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody({ role: "assistant", content: withNull }))));
    const response = await provider(fetchImpl, { responseFormat: "json_object" }).complete(request);
    expect(sentBody(fetchImpl).response_format).toEqual({ type: "json_object" });
    // Nothing forces nulls in JSON mode, so the text goes to the validator exactly as the model wrote it.
    expect(response.text).toBe(withNull);
  });

  it("falls back to JSON mode for a prompt version without a registered response schema", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl).complete({ ...request, promptVersion: "unregistered-v9" });
    expect(sentBody(fetchImpl).response_format).toEqual({ type: "json_object" });
  });

  it.each(REASONING_EFFORTS.filter((effort) => effort !== "default"))("sends reasoning_effort %s when configured", async (reasoningEffort) => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl, { reasoningEffort }).complete(request);
    expect(sentBody(fetchImpl).reasoning_effort).toBe(reasoningEffort);
  });

  it("omits reasoning_effort for a model that does not accept it when configured as default", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl, { reasoningEffort: "default" }).complete(request);
    expect(sentBody(fetchImpl)).not.toHaveProperty("reasoning_effort");
  });

  it("sends the bearer key, JSON content type, refuses redirects and bypasses caches", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl).complete(request);

    const init = sentInit(fetchImpl);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("caps max_completion_tokens at AI_MAX_OUTPUT_TOKENS and keeps smaller request budgets", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl, { maxOutputTokens: 400 }).complete({ ...request, maxOutputTokens: 1200 });
    expect(sentBody(fetchImpl).max_completion_tokens).toBe(400);

    const second = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(second).complete({ ...request, maxOutputTokens: 300 });
    expect(sentBody(second).max_completion_tokens).toBe(300);
  });

  it("normalizes a trailing slash of the base URL", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await provider(fetchImpl, { baseUrl: `${BASE}//` }).complete(request);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${BASE}/chat/completions`);
  });

  it("rejects an invalid request with PROVIDER_ERROR without calling fetch", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await expectProviderError(provider(fetchImpl).complete({ ...request, maxOutputTokens: 0 }), "PROVIDER_ERROR");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("exposes id and model but not the API key", () => {
    const p = provider(fakeFetch(() => Promise.resolve(jsonResponse(completionBody()))));
    expect(p.id).toBe(OPENAI_COMPATIBLE_PROVIDER_ID);
    expect(p.model).toBe(MODEL);
    expect(JSON.stringify(p)).not.toContain(API_KEY);
    expect(Object.values(p).some((v) => typeof v === "string" && v.includes(API_KEY))).toBe(false);
  });
});

describe("OpenAI_Compatible_Adapter response", () => {
  it("returns the message content and maps token usage", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    await expect(provider(fetchImpl).complete(request)).resolves.toEqual({
      text: MODEL_TEXT,
      usage: { inputTokens: 120, outputTokens: 30 },
    });
  });

  it("omits usage when the provider reports none", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody(undefined, { usage: undefined }))));
    await expect(provider(fetchImpl).complete(request)).resolves.toEqual({ text: MODEL_TEXT });
  });

  it.each([401, 429, 500, 503])("maps HTTP %i to PROVIDER_ERROR without echoing the body", async (status) => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(`{"error":"bad key ${API_KEY}"}`, status)));
    const error = await rejectionOf(provider(fetchImpl).complete(request));
    expect(error).toMatchObject({ code: "PROVIDER_ERROR", message: "PROVIDER_ERROR" });
    expect(String(error)).not.toContain(API_KEY);
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["no choices", JSON.stringify({ choices: [] })],
    ["null content", completionBody({ role: "assistant", content: null })],
    ["tool calls", completionBody({ role: "assistant", content: MODEL_TEXT, tool_calls: [{ id: "t1", type: "function", function: { name: "x", arguments: "{}" } }] })],
    ["function call", completionBody({ role: "assistant", content: MODEL_TEXT, function_call: { name: "x", arguments: "{}" } })],
    ["refusal", completionBody({ role: "assistant", content: MODEL_TEXT, refusal: "I cannot help with that." })],
  ])("maps %s to PROVIDER_ERROR", async (_label, body) => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(body)));
    await expectProviderError(provider(fetchImpl).complete(request), "PROVIDER_ERROR");
  });

  // Strict Structured Outputs force every property to be present; optional ones arrive as null.
  // The Explanation contract has no null, so the adapter drops them before the validator sees the text.
  it("drops the null optional properties that strict structured outputs force the model to send", async () => {
    const strict = {
      anomalyType: "Amount_Difference",
      ruleId: null,
      summary: "s",
      verifiedFacts: [
        { movementId: null, field: "amountDifference", value: "250.00", currency: "COP" },
        { movementId: "BANK-1", field: "date", value: "2026-03-05", currency: null },
      ],
      hypotheses: [],
      recommendations: ["verify_amounts"],
      uncertainty: "Low",
      citedMovementIds: ["BANK-1"],
    };
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody({ role: "assistant", content: JSON.stringify(strict) }))));
    const response = await provider(fetchImpl).complete(request);
    expect(JSON.parse(response.text)).toEqual({
      anomalyType: "Amount_Difference",
      summary: "s",
      verifiedFacts: [
        { field: "amountDifference", value: "250.00", currency: "COP" },
        { movementId: "BANK-1", field: "date", value: "2026-03-05" },
      ],
      hypotheses: [],
      recommendations: ["verify_amounts"],
      uncertainty: "Low",
      citedMovementIds: ["BANK-1"],
    });
  });

  it("returns content that is not JSON unchanged, for the Explanation validator to reject", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody({ role: "assistant", content: "not json {" }))));
    await expect(provider(fetchImpl).complete(request)).resolves.toMatchObject({ text: "not json {" });
  });

  it.each(["length", "content_filter"])("maps finish_reason %s (truncated or filtered output, still billed) to PROVIDER_ERROR", async (reason) => {
    const body = JSON.stringify({
      choices: [{ index: 0, message: { role: "assistant", content: MODEL_TEXT }, finish_reason: reason }],
      usage: { prompt_tokens: 10, completion_tokens: 800 },
    });
    await expectProviderError(provider(fakeFetch(() => Promise.resolve(jsonResponse(body)))).complete(request), "PROVIDER_ERROR");
  });

  it("maps finish_reason tool_calls to PROVIDER_ERROR", async () => {
    const body = JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: MODEL_TEXT }, finish_reason: "tool_calls" }] });
    await expectProviderError(provider(fakeFetch(() => Promise.resolve(jsonResponse(body)))).complete(request), "PROVIDER_ERROR");
  });

  it("rejects a body larger than the response cap", async () => {
    const huge = completionBody({ role: "assistant", content: "x".repeat(MAX_RESPONSE_BYTES) });
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(huge)));
    await expectProviderError(provider(fetchImpl).complete(request), "PROVIDER_ERROR");
  });

  it("rejects a body that is not valid UTF-8", async () => {
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    await expectProviderError(provider(fakeFetch(() => Promise.resolve(jsonResponse(bytes)))).complete(request), "PROVIDER_ERROR");
  });

  it("maps a network failure to PROVIDER_ERROR", async () => {
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expectProviderError(provider(fetchImpl).complete(request), "PROVIDER_ERROR");
  });
});

describe("OpenAI_Compatible_Adapter abort and timeout", () => {
  it("rejects with PROVIDER_ABORTED without calling fetch when the signal is already aborted", async () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    const controller = new AbortController();
    controller.abort();
    await expectProviderError(provider(fetchImpl).complete(request, { signal: controller.signal }), "PROVIDER_ABORTED");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("aborts the in-flight fetch when the caller's signal aborts", async () => {
    const fetchImpl = hangingFetch();
    const controller = new AbortController();
    const pending = provider(fetchImpl).complete(request, { signal: controller.signal });
    controller.abort();
    await expectProviderError(pending, "PROVIDER_ABORTED");
    expect(sentInit(fetchImpl).signal?.aborted).toBe(true);
  });

  it("enforces its own deadline of AI_TIMEOUT_MS plus grace", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = hangingFetch();
      const pending = provider(fetchImpl, { timeoutMs: 1_000 }).complete(request);
      const outcome = rejectionOf(pending);
      await vi.advanceTimersByTimeAsync(1_000 + ADAPTER_TIMEOUT_GRACE_MS - 1);
      expect(sentInit(fetchImpl).signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toMatchObject({ code: "PROVIDER_ABORTED" });
      expect(sentInit(fetchImpl).signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for a fetch that ignores the abort signal", async () => {
    const fetchImpl = fakeFetch(() => new Promise<Response>(() => undefined));
    const pending = provider(fetchImpl, { timeoutMs: 10, timeoutGraceMs: 0 }).complete(request);
    await expectProviderError(pending, "PROVIDER_ABORTED");
  });
});

describe("readOpenAiCompatibleConfig", () => {
  const validEnv = {
    FISCALBRIDGE_LLM_BASE_URL: BASE,
    FISCALBRIDGE_LLM_MODEL: MODEL,
    FISCALBRIDGE_LLM_API_KEY: API_KEY,
  };

  it("applies the defaults AI_TIMEOUT_MS 15,000, AI_MAX_OUTPUT_TOKENS 800 and AI_REASONING_EFFORT none", () => {
    expect(readOpenAiCompatibleConfig(validEnv)).toEqual({
      ok: true,
      value: { baseUrl: BASE, model: MODEL, apiKey: API_KEY, timeoutMs: 15_000, maxOutputTokens: 800, reasoningEffort: "none", responseFormat: "json_schema" },
    });
  });

  it("keeps the preferred model identifier gpt-6-luna as an ordinary configurable value", () => {
    for (const model of ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]) {
      const result = readOpenAiCompatibleConfig({ ...validEnv, FISCALBRIDGE_LLM_MODEL: model });
      expect(result.ok && result.value.model).toBe(model);
    }
  });

  it.each(REASONING_EFFORTS)("accepts AI_REASONING_EFFORT=%s", (value) => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, AI_REASONING_EFFORT: value });
    expect(result.ok && result.value.reasoningEffort).toBe(value);
  });

  it.each(RESPONSE_FORMATS)("accepts AI_RESPONSE_FORMAT=%s", (value) => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, AI_RESPONSE_FORMAT: value });
    expect(result.ok && result.value.responseFormat).toBe(value);
  });

  it.each(["json", "JSON_SCHEMA", "text", "schema"])("rejects AI_RESPONSE_FORMAT=%s", (value) => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, AI_RESPONSE_FORMAT: value })).toEqual({ ok: false, error: "AI_RESPONSE_FORMAT_INVALID" });
  });

  it("treats a blank AI_RESPONSE_FORMAT as unset: the strict schema", () => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, AI_RESPONSE_FORMAT: "  " });
    expect(result.ok && result.value.responseFormat).toBe("json_schema");
  });

  it("treats a blank AI_REASONING_EFFORT as unset", () => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, AI_REASONING_EFFORT: "   " });
    expect(result.ok && result.value.reasoningEffort).toBe("none");
  });

  it.each(["None", "LOW", "minimum", "0", "low;high", "auto"])("rejects AI_REASONING_EFFORT=%s", (value) => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, AI_REASONING_EFFORT: value })).toEqual({ ok: false, error: "AI_REASONING_EFFORT_INVALID" });
  });

  it("reads only the seven allowed variables", () => {
    const read = new Set<string>();
    const env = new Proxy<Record<string, string | undefined>>(
      {
        ...validEnv,
        AI_MODE: "real",
        AI_REAL_PROVIDER_ENABLED: "true",
        OPENAI_API_KEY: "other-key",
        OPENAI_BASE_URL: "https://other.example.invalid/v1",
        OPENAI_MODEL: "other-model",
        HOME: "/home/demo",
      },
      {
        get(target, key, receiver) {
          if (typeof key === "string") read.add(key);
          return Reflect.get(target, key, receiver) as string | undefined;
        },
      },
    );
    const result = readOpenAiCompatibleConfig(env);
    expect(result.ok).toBe(true);
    expect([...read].sort()).toEqual([...OPENAI_COMPATIBLE_ENV_KEYS].sort());
  });

  it("ignores generic vendor variables", () => {
    expect(
      readOpenAiCompatibleConfig({ OPENAI_API_KEY: "other-key", OPENAI_BASE_URL: "https://other.example.invalid/v1", OPENAI_MODEL: "m" }),
    ).toEqual({ ok: false, error: "AI_REAL_PROVIDER_NOT_CONFIGURED" });
  });

  it.each(["FISCALBRIDGE_LLM_BASE_URL", "FISCALBRIDGE_LLM_MODEL", "FISCALBRIDGE_LLM_API_KEY"] as const)(
    "returns AI_REAL_PROVIDER_NOT_CONFIGURED when %s is missing or blank",
    (key) => {
      expect(readOpenAiCompatibleConfig({ ...validEnv, [key]: undefined })).toEqual({ ok: false, error: "AI_REAL_PROVIDER_NOT_CONFIGURED" });
      expect(readOpenAiCompatibleConfig({ ...validEnv, [key]: "   " })).toEqual({ ok: false, error: "AI_REAL_PROVIDER_NOT_CONFIGURED" });
    },
  );

  it.each([
    "http://llm.example.invalid/v1",
    "ftp://llm.example.invalid/v1",
    "https://user:pass@llm.example.invalid/v1",
    "https://llm.example.invalid/v1?key=x",
    "https://llm.example.invalid/v1#frag",
    "llm.example.invalid/v1",
    "not a url",
  ])("rejects the base URL %s", (baseUrl) => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, FISCALBRIDGE_LLM_BASE_URL: baseUrl })).toEqual({ ok: false, error: "LLM_BASE_URL_INVALID" });
  });

  it.each([
    ["http://localhost:8080/v1", "http://localhost:8080/v1"],
    ["http://127.0.0.1:4010/", "http://127.0.0.1:4010"],
    ["http://[::1]:4010/v1", "http://[::1]:4010/v1"],
    [`${BASE}///`, BASE],
  ])("accepts the base URL %s as %s", (baseUrl, normalized) => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, FISCALBRIDGE_LLM_BASE_URL: baseUrl });
    expect(result.ok && result.value.baseUrl).toBe(normalized);
  });

  it.each(["abc", "1.5", "-1", "0", "300001", "1e3", "0x10", "15000ms"])("rejects AI_TIMEOUT_MS=%s", (value) => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, AI_TIMEOUT_MS: value })).toEqual({ ok: false, error: "AI_TIMEOUT_MS_INVALID" });
  });

  it.each(["0", "8193", "12.0", "-5", "many"])("rejects AI_MAX_OUTPUT_TOKENS=%s", (value) => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, AI_MAX_OUTPUT_TOKENS: value })).toEqual({ ok: false, error: "AI_MAX_OUTPUT_TOKENS_INVALID" });
  });

  it("accepts explicit integer limits", () => {
    const result = readOpenAiCompatibleConfig({ ...validEnv, AI_TIMEOUT_MS: "30000", AI_MAX_OUTPUT_TOKENS: "400" });
    expect(result.ok && [result.value.timeoutMs, result.value.maxOutputTokens]).toEqual([30_000, 400]);
  });

  it("rejects a model or key with spaces or control characters", () => {
    expect(readOpenAiCompatibleConfig({ ...validEnv, FISCALBRIDGE_LLM_MODEL: "demo model" })).toEqual({ ok: false, error: "LLM_MODEL_INVALID" });
    expect(readOpenAiCompatibleConfig({ ...validEnv, FISCALBRIDGE_LLM_API_KEY: "key\r\nX-Injected: 1" })).toEqual({ ok: false, error: "LLM_API_KEY_INVALID" });
  });

  it("makes createOpenAiCompatibleProvider throw a code-only TypeError for an unusable configuration", () => {
    const fetchImpl = fakeFetch(() => Promise.resolve(jsonResponse(completionBody())));
    expect(() => provider(fetchImpl, { baseUrl: "http://llm.example.invalid" })).toThrow(new TypeError("LLM_BASE_URL_INVALID"));
    expect(() => provider(fetchImpl, { timeoutMs: 0 })).toThrow(new TypeError("AI_TIMEOUT_MS_INVALID"));
  });
});

describe("OpenAI_Compatible_Adapter failure diagnostics (FB-AI-REAL-01)", () => {
  /** The reasons reported for `fetchImpl`'s behaviour, collected through the `onFailure` hook. */
  async function reasonsFor(respond: (...args: FetchArgs) => Promise<Response>, overrides: Partial<OpenAiCompatibleProviderOptions> = {}): Promise<string[]> {
    const reasons: string[] = [];
    const p = provider(fakeFetch(respond), { onFailure: (reason) => reasons.push(reason), ...overrides });
    await rejectionOf(p.complete(request));
    return reasons;
  }
  const body = (message: Record<string, unknown>, finish = "stop") =>
    JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

  it.each([
    [400, "HTTP_400"],
    [401, "HTTP_401"],
    [403, "HTTP_403"],
    [404, "HTTP_404"],
    [429, "HTTP_429"],
    [500, "HTTP_5XX"],
    [503, "HTTP_5XX"],
    [418, "HTTP_OTHER"],
  ])("reports HTTP %i as %s, a status code only", async (status, reason) => {
    expect(await reasonsFor(() => Promise.resolve(jsonResponse(`{"error":"secret ${API_KEY}"}`, status)))).toEqual([reason]);
  });

  it.each([
    ["a network failure", () => Promise.reject(new TypeError("fetch failed")), "NETWORK_ERROR"],
    ["a body that is not JSON", () => Promise.resolve(jsonResponse("{not json")), "BODY_INVALID"],
    ["an answer cut off by the token limit", () => Promise.resolve(jsonResponse(body({ role: "assistant", content: "{" }, "length"))), "OUTPUT_TRUNCATED"],
    ["a filtered answer", () => Promise.resolve(jsonResponse(body({ role: "assistant", content: "" }, "content_filter"))), "OUTPUT_UNUSABLE"],
    ["a tool call", () => Promise.resolve(jsonResponse(body({ role: "assistant", content: null, tool_calls: [{ id: "t" }] }, "tool_calls"))), "OUTPUT_UNUSABLE"],
    ["a refusal", () => Promise.resolve(jsonResponse(body({ role: "assistant", content: "x", refusal: "no" }))), "OUTPUT_UNUSABLE"],
  ] as const)("reports %s as %s", async (_name, respond, reason) => {
    expect(await reasonsFor(respond)).toEqual([reason]);
  });

  it("reports an abort as ABORTED", async () => {
    const reasons: string[] = [];
    const controller = new AbortController();
    controller.abort();
    await rejectionOf(provider(hangingFetch(), { onFailure: (reason) => reasons.push(reason) }).complete(request, { signal: controller.signal }));
    expect(reasons).toEqual(["ABORTED"]);
  });

  it("reports nothing for a successful call", async () => {
    const reasons: string[] = [];
    await provider(fakeFetch(() => Promise.resolve(jsonResponse(completionBody()))), { onFailure: (reason) => reasons.push(reason) }).complete(request);
    expect(reasons).toEqual([]);
  });

  it("is not affected by a hook that throws: the call still ends with PROVIDER_ERROR", async () => {
    const p = provider(fakeFetch(() => Promise.resolve(jsonResponse("{}", 500))), {
      onFailure: () => {
        throw new Error(`hook failed ${API_KEY}`);
      },
    });
    await expectProviderError(p.complete(request), "PROVIDER_ERROR");
  });
});