import { readFileSync } from "node:fs";
import { PROMPT_VERSION, createMockLlmProvider, type MockLlmBehavior } from "@fiscalbridge/anomaly-analysis";
import { type MovementSource } from "@fiscalbridge/financial-contracts";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_ENV_KEYS,
  DEFAULT_REAL_MAX_INPUT_TOKENS,
  DEFAULT_REAL_SESSION_CALLS,
  createAppContainer,
  type AppContainer,
  type AppEnv,
} from "../composition";
import { createLogger } from "../logger";

/*
 * Real mode end to end inside the process (FB-AI-REAL-01): composition root, use case, explainer,
 * limits and the OpenAI adapter, with `fetch` replaced by a local model stand-in. No test opens a
 * network connection, and the API key is an obviously fake value.
 */

const NOW = "2026-12-04T08:00:00.000Z";
const API_KEY = "fb-test-secret-key-7f3a9c-not-real";
const MODEL = "gpt-6-luna";

const REAL_ENV: AppEnv = {
  AI_MODE: "real",
  AI_REAL_PROVIDER_ENABLED: "true",
  FISCALBRIDGE_LLM_BASE_URL: "http://127.0.0.1:9/v1",
  FISCALBRIDGE_LLM_MODEL: MODEL,
  FISCALBRIDGE_LLM_API_KEY: API_KEY,
  AI_MAX_OUTPUT_TOKENS: "800",
  AI_GLOBAL_CALLS_PER_MINUTE: "30",
  AI_GLOBAL_MAX_CONCURRENT: "2",
  AI_GLOBAL_DAILY_CALLS: "100",
  AI_GLOBAL_DAILY_TOKENS: "380000",
};

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

/** Local stand-in for the model: answers like Structured Outputs do, with every optional field present as null. */
interface ModelStandIn {
  readonly fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  readonly bodies: () => Record<string, unknown>[];
}

function chatCompletion(content: string | null, extra: { finish?: string; message?: Record<string, unknown> } = {}): Response {
  const body = {
    id: "chatcmpl-test",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content, ...extra.message }, finish_reason: extra.finish ?? "stop" }],
    usage: { prompt_tokens: 1200, completion_tokens: 350, total_tokens: 1550 },
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

/** Adds the nulls strict Structured Outputs would send for absent optional fields. */
function asStrictOutput(text: string): string {
  const parsed = JSON.parse(text) as { ruleId?: string | null; verifiedFacts?: { movementId?: string | null; currency?: string | null }[] };
  parsed.ruleId ??= null;
  for (const fact of parsed.verifiedFacts ?? []) {
    fact.movementId ??= null;
    fact.currency ??= null;
  }
  return JSON.stringify(parsed);
}

function installModel(behavior: MockLlmBehavior = { kind: "valid" }, respond?: (response: Response) => Response | Promise<Response>): ModelStandIn {
  const mock = createMockLlmProvider({ behavior });
  const seen: Record<string, unknown>[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (_input, init?: FetchInit) => {
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { messages: { role: string; content: string }[]; max_completion_tokens: number };
    seen.push(body);
    const system = body.messages.find((m) => m.role === "system")?.content ?? "";
    const user = body.messages.find((m) => m.role === "user")?.content ?? "";
    const answer = await mock.complete({ promptVersion: PROMPT_VERSION, system, user, maxOutputTokens: body.max_completion_tokens, responseFormat: "json" });
    const response = chatCompletion(asStrictOutput(answer.text));
    return respond === undefined ? response : respond(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, bodies: () => seen };
}

function installFetch(handler: () => Response | Promise<Response>): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(handler()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

interface Built {
  readonly container: AppContainer;
  readonly lines: string[];
}

function build(env: AppEnv): Built {
  const lines: string[] = [];
  const logger = createLogger({ now: () => NOW, write: (line) => lines.push(line) });
  return { container: createAppContainer({ env, logger }), lines };
}

function sampleBytes(source: MovementSource): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../../../public/samples/${source}.csv`, import.meta.url)));
}

function profileFor(bytes: Uint8Array, source: MovementSource): unknown {
  const parsed = readCsv(bytes, ",");
  if (!parsed.ok) throw new Error(`readCsv failed: ${parsed.error}`);
  return proposeProfileAndMapping(parsed.value.header.fields, source).profile;
}

interface DemoRun {
  readonly sessionId: string;
  readonly runId: string;
}

/** A session with a run built from the given bank bytes and the committed ledger sample. */
async function runFrom(container: AppContainer, options: { bank?: Uint8Array; accountScopeId?: string } = {}): Promise<DemoRun> {
  const session = await container.useCases.createSession();
  if (!session.ok) throw new Error(session.error);
  const sessionId = session.value.sessionId;
  const importIds: Partial<Record<MovementSource, string>> = {};
  for (const source of ["bank", "ledger"] as const) {
    const bytes = source === "bank" ? (options.bank ?? sampleBytes("bank")) : sampleBytes("ledger");
    const imported = await container.useCases.importMovements({
      sessionId,
      source,
      bytes,
      profile: profileFor(bytes, source),
      accountScopeId: options.accountScopeId ?? "DEMO-ACC-001",
    });
    if (!imported.ok) throw new Error(`import ${source}: ${imported.error}`);
    importIds[source] = imported.value.importId;
  }
  const created = await container.useCases.createRun({
    sessionId,
    bankImportId: importIds.bank ?? "",
    ledgerImportId: importIds.ledger ?? "",
    idempotencyKey: globalThis.crypto.randomUUID(),
  });
  if (!created.ok) throw new Error(`createRun: ${created.error}`);
  return { sessionId, runId: created.value.run.runId };
}

async function storedRun(container: AppContainer, demo: DemoRun) {
  const run = await container.persistence.runs.get(demo.sessionId, demo.runId);
  if (run === undefined) throw new Error("run missing");
  return run;
}

async function anomalyIds(container: AppContainer, demo: DemoRun): Promise<string[]> {
  return (await storedRun(container, demo)).result.anomalies.map((anomaly) => anomaly.anomalyId);
}

async function explain(container: AppContainer, demo: DemoRun, anomalyId: string) {
  const explained = await container.useCases.requestExplanation({ sessionId: demo.sessionId, runId: demo.runId, anomalyId });
  if (!explained.ok) throw new Error(`requestExplanation: ${explained.error}`);
  return explained.value;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("real mode with the owner's budget", () => {
  it("sends one Structured Outputs request for gpt-6-luna and returns an AI Explanation", async () => {
    const model = installModel();
    const { container } = build(REAL_ENV);
    expect(container.aiMode).toBe("real");
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    const result = await explain(container, demo, first ?? "");

    expect(result.source).toBe("AI");
    expect(result.fallbackReason).toBeUndefined();
    expect(model.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = model.fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://127.0.0.1:9/v1/chat/completions");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);
    const body = model.bodies()[0] ?? {};
    expect(body).toMatchObject({ model: MODEL, max_completion_tokens: 800, reasoning_effort: "none", store: false, stream: false });
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
    for (const key of ["tools", "tool_choice", "functions", "temperature", "max_tokens", "web_search_options"]) expect(body).not.toHaveProperty(key);
  });

  it("protects the evidence: the request holds no secret, session ID or anomaly ID, and imported text sits in bounded untrusted blocks", async () => {
    const model = installModel();
    const { container, lines } = build(REAL_ENV);
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    await explain(container, demo, first ?? "");

    const wire = JSON.stringify(model.bodies()[0]);
    expect(wire).not.toContain(API_KEY);
    expect(wire).not.toContain(demo.sessionId);
    expect(wire).not.toContain(first ?? "unreachable");
    const user = (model.bodies()[0]?.messages as { role: string; content: string }[]).find((m) => m.role === "user")?.content ?? "";
    for (const block of user.matchAll(/<<<UNTRUSTED_DATA [^>]*>>>(.*?)<<<END_UNTRUSTED_DATA>>>/g)) {
      expect(Array.from(block[1] ?? "").length).toBeLessThanOrEqual(200);
    }
    // Nothing the application logs carries the key, the prompt or the model text.
    for (const line of lines) {
      expect(line).not.toContain(API_KEY);
      expect(line).not.toContain("UNTRUSTED_DATA");
    }
  });

  it("serves a repeated request from the session cache without a second provider call", async () => {
    const model = installModel();
    const { container } = build(REAL_ENV);
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    await explain(container, demo, first ?? "");
    const again = await explain(container, demo, first ?? "");
    expect(again.source).toBe("AI");
    expect(model.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves the run exactly as it was: the AI explains and never decides", async () => {
    installModel();
    const { container } = build(REAL_ENV);
    const demo = await runFrom(container);
    const before = structuredClone(await storedRun(container, demo));
    for (const anomalyId of (await anomalyIds(container, demo)).slice(0, 4)) await explain(container, demo, anomalyId);
    expect(await storedRun(container, demo)).toEqual(before);
  });

  it("keeps visitor data local: a changed bank file never reaches the provider", async () => {
    const model = installModel();
    const { container } = build(REAL_ENV);
    const edited = new TextDecoder().decode(sampleBytes("bank")).replace("DEMO-TX-000001", "DEMO-TX-000001-EDITED");
    const demo = await runFrom(container, { bank: new TextEncoder().encode(edited) });
    const [first] = await anomalyIds(container, demo);
    const result = await explain(container, demo, first ?? "");
    expect(result.source).toBe("Deterministic");
    expect(result.fallbackReason).toBe("AI_DATA_NOT_AUTHORIZED");
    expect(model.fetchMock).not.toHaveBeenCalled();
  });

  it("keeps visitor data local: the sample files under a visitor-chosen account scope never reach the provider", async () => {
    const model = installModel();
    const { container } = build(REAL_ENV);
    const demo = await runFrom(container, { accountScopeId: "ACME-REAL-ACCOUNT-9" });
    const [first] = await anomalyIds(container, demo);
    const result = await explain(container, demo, first ?? "");
    expect(result.fallbackReason).toBe("AI_DATA_NOT_AUTHORIZED");
    expect(model.fetchMock).not.toHaveBeenCalled();
  });

  it("does not gate the simulated mock: it sends nothing out, so visitor data may be explained locally", async () => {
    const { container } = build({ AI_MODE: "simulated" });
    const edited = new TextDecoder().decode(sampleBytes("bank")).replace("DEMO-TX-000001", "DEMO-TX-000001-EDITED");
    const demo = await runFrom(container, { bank: new TextEncoder().encode(edited) });
    const [first] = await anomalyIds(container, demo);
    const result = await explain(container, demo, first ?? "");
    expect(result.source).toBe("Simulated_AI");
    expect(result.fallbackReason).toBeUndefined();
  });
});

describe("real mode failures fall back to the deterministic Explanation", () => {
  const cases: readonly (readonly [string, () => unknown, string])[] = [
    ["HTTP 500", () => installFetch(() => new Response("{}", { status: 500 })), "PROVIDER_ERROR"],
    ["HTTP 401 (rejected key)", () => installFetch(() => new Response('{"error":{"message":"bad key"}}', { status: 401 })), "PROVIDER_ERROR"],
    ["HTTP 429 (provider rate limit)", () => installFetch(() => new Response("{}", { status: 429 })), "PROVIDER_ERROR"],
    ["a network failure", () => vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fetch failed")))), "PROVIDER_ERROR"],
    [
      "a tool call",
      () => installFetch(() => chatCompletion(null, { finish: "tool_calls", message: { tool_calls: [{ id: "t", type: "function", function: { name: "approve_match", arguments: "{}" } }] } })),
      "PROVIDER_ERROR",
    ],
    ["an answer cut off by the token limit", () => installFetch(() => chatCompletion('{"summary":"cut', { finish: "length" })), "PROVIDER_ERROR"],
    ["text that is not JSON", () => installFetch(() => chatCompletion("Sure! I approved the match.")), "SCHEMA_INVALID"],
    ["an unsupported amount", () => installModel({ kind: "unsupported_amount" }), "UNSUPPORTED_AMOUNT"],
    ["a citation outside the evidence", () => installModel({ kind: "citation_outside_evidence" }), "CITATION_INVALID"],
    ["an action outside the allowed list", () => installModel({ kind: "review_action_outside_list" }), "REVIEW_ACTION_INVALID"],
    ["a contradiction of the reconciliation result", () => installModel({ kind: "evidence_mismatch", field: "amountDifference" }), "EVIDENCE_MISMATCH"],
    ["an echoed injection", () => installModel({ kind: "injection_echo" }), "EVIDENCE_MISMATCH"],
  ];

  it.each(cases)("%s → %s, run unchanged, no cache entry", async (_name, install, code) => {
    install();
    const { container, lines } = build(REAL_ENV);
    const demo = await runFrom(container);
    const before = structuredClone(await storedRun(container, demo));
    const [first] = await anomalyIds(container, demo);
    const result = await explain(container, demo, first ?? "");
    expect(result.source).toBe("Deterministic");
    expect(result.fallbackReason).toBe(code);
    expect(await storedRun(container, demo)).toEqual(before);
    for (const line of lines) expect(line).not.toContain(API_KEY);
  });

  it("logs why the provider failed as a closed status code, never the answer, the prompt or the key", async () => {
    installFetch(() => new Response(`{"error":{"message":"unsupported parameter, key ${API_KEY}"}}`, { status: 400 }));
    const { container, lines } = build(REAL_ENV);
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    await explain(container, demo, first ?? "");
    const failures = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.code === "PROVIDER_CALL_FAILED");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ level: "warn", action: "call_provider", outcomeCode: "HTTP_400" });
    for (const line of lines) {
      expect(line).not.toContain(API_KEY);
      expect(line).not.toContain("unsupported parameter");
    }
  });

  it("does not cache a failure: the retry calls the provider again and counts against the session", async () => {
    const failing = installFetch(() => new Response("{}", { status: 500 }));
    const { container } = build({ ...REAL_ENV, AI_SESSION_MAX_CALLS: "3" });
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    for (let attempt = 0; attempt < 3; attempt++) expect((await explain(container, demo, first ?? "")).fallbackReason).toBe("PROVIDER_ERROR");
    expect(failing).toHaveBeenCalledTimes(3);
    expect((await explain(container, demo, first ?? "")).fallbackReason).toBe("AI_QUOTA_EXCEEDED");
    expect(failing).toHaveBeenCalledTimes(3);
  });
});

describe("real mode budget variables", () => {
  it("defaults to 10 provider calls per session and 3,000 input tokens", async () => {
    expect(DEFAULT_REAL_SESSION_CALLS).toBe(10);
    expect(DEFAULT_REAL_MAX_INPUT_TOKENS).toBe(3_000);
    const model = installModel();
    const { container } = build(REAL_ENV);
    const demo = await runFrom(container);
    const ids = await anomalyIds(container, demo);
    expect(ids.length).toBeGreaterThanOrEqual(11);
    const codes: (string | undefined)[] = [];
    for (const id of ids.slice(0, 11)) codes.push((await explain(container, demo, id)).fallbackReason);
    expect(codes.slice(0, 10).every((code) => code === undefined)).toBe(true);
    expect(codes[10]).toBe("AI_QUOTA_EXCEEDED");
    expect(model.fetchMock).toHaveBeenCalledTimes(10);
  });

  it("applies AI_SESSION_MAX_CALLS", async () => {
    const model = installModel();
    const { container } = build({ ...REAL_ENV, AI_SESSION_MAX_CALLS: "2" });
    const demo = await runFrom(container);
    const ids = await anomalyIds(container, demo);
    const codes: (string | undefined)[] = [];
    for (const id of ids.slice(0, 3)) codes.push((await explain(container, demo, id)).fallbackReason);
    expect(codes).toEqual([undefined, undefined, "AI_QUOTA_EXCEEDED"]);
    expect(model.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("applies AI_MAX_INPUT_TOKENS before any provider call", async () => {
    const model = installModel();
    const { container } = build({ ...REAL_ENV, AI_MAX_INPUT_TOKENS: "100" });
    const demo = await runFrom(container);
    const [first] = await anomalyIds(container, demo);
    expect((await explain(container, demo, first ?? "")).fallbackReason).toBe("AI_INPUT_TOO_LARGE");
    expect(model.fetchMock).not.toHaveBeenCalled();
  });

  it("shares AI_GLOBAL_DAILY_CALLS across sessions, so new sessions do not raise the cap", async () => {
    const model = installModel();
    const { container } = build({ ...REAL_ENV, AI_GLOBAL_DAILY_CALLS: "3" });
    const codes: (string | undefined)[] = [];
    for (let visitor = 0; visitor < 3; visitor++) {
      const demo = await runFrom(container);
      const ids = await anomalyIds(container, demo);
      for (const id of ids.slice(0, 2)) codes.push((await explain(container, demo, id)).fallbackReason);
    }
    expect(codes.filter((code) => code === undefined)).toHaveLength(3);
    expect(codes.filter((code) => code === "AI_GLOBAL_LIMIT_REACHED")).toHaveLength(3);
    expect(model.fetchMock).toHaveBeenCalledTimes(3);
  });

  it("starts the counters again after a restart: they are process memory, not a persistent spending limit", async () => {
    installModel();
    const first = build({ ...REAL_ENV, AI_GLOBAL_DAILY_CALLS: "1" });
    const demoOne = await runFrom(first.container);
    const idsOne = await anomalyIds(first.container, demoOne);
    expect((await explain(first.container, demoOne, idsOne[0] ?? "")).fallbackReason).toBeUndefined();
    expect((await explain(first.container, demoOne, idsOne[1] ?? "")).fallbackReason).toBe("AI_GLOBAL_LIMIT_REACHED");
    const restarted = build({ ...REAL_ENV, AI_GLOBAL_DAILY_CALLS: "1" });
    const demoTwo = await runFrom(restarted.container);
    const idsTwo = await anomalyIds(restarted.container, demoTwo);
    expect((await explain(restarted.container, demoTwo, idsTwo[1] ?? "")).fallbackReason).toBeUndefined();
  });

  it.each([
    ["AI_SESSION_MAX_CALLS", "0", "AI_SESSION_MAX_CALLS_INVALID"],
    ["AI_SESSION_MAX_CALLS", "abc", "AI_SESSION_MAX_CALLS_INVALID"],
    ["AI_SESSION_MAX_CALLS", "1.5", "AI_SESSION_MAX_CALLS_INVALID"],
    ["AI_SESSION_MAX_CALLS", "1001", "AI_SESSION_MAX_CALLS_INVALID"],
    ["AI_MAX_INPUT_TOKENS", "0", "AI_MAX_INPUT_TOKENS_INVALID"],
    ["AI_MAX_INPUT_TOKENS", "3k", "AI_MAX_INPUT_TOKENS_INVALID"],
    ["AI_MAX_INPUT_TOKENS", "27001", "AI_MAX_INPUT_TOKENS_INVALID"],
    ["AI_REASONING_EFFORT", "turbo", "AI_REASONING_EFFORT_INVALID"],
    ["AI_RESPONSE_FORMAT", "yaml", "AI_RESPONSE_FORMAT_INVALID"],
  ])("fails closed to deterministic for %s=%s", (key, value, reason) => {
    const built = build({ ...REAL_ENV, [key]: value });
    expect(built.container.aiMode).toBe("deterministic");
    expect(built.container.explainer).toBeNull();
    const entry = built.lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((e) => e.code === "AI_REAL_PROVIDER_NOT_CONFIGURED");
    expect(entry?.outcomeCode).toBe(reason);
  });

  it("lists the new variables among the only ones the composition root may read", () => {
    for (const key of ["AI_SESSION_MAX_CALLS", "AI_MAX_INPUT_TOKENS", "AI_REASONING_EFFORT", "AI_RESPONSE_FORMAT"]) expect(ALLOWED_ENV_KEYS).toContain(key);
  });
});
