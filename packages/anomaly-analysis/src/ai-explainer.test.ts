import {
  evidenceHash,
  type DemoSessionId,
  type ExplanationCacheKey,
  type ExplanationRecord,
  type LlmRequest,
  type LlmResponse,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { BANK_R4, LEDGER_R4, r4Case, r4Match, resultOf } from "../test/prompt-fixtures.js";
import {
  DEFAULT_MAX_INPUT_TOKENS,
  DEFAULT_SESSION_PROVIDER_CALLS,
  createAiExplainer,
  estimateInputTokens,
  estimateRequestTokens,
  type AiExplainer,
  type AiExplainerOptions,
  type AiTimerPort,
  type ExplanationCachePort,
  type ProviderCallQuotaErrorCode,
  type ProviderCallQuotaPort,
} from "./ai-explainer.js";
import { explainDeterministic } from "./deterministic.js";
import { createGlobalAiLimiter, type AiClockPort, type GlobalAiLimiter, type GlobalAiLimits } from "./global-ai-limits.js";
import { LlmProviderError, type LlmCallOptions, type LlmProvider } from "./llm-port.js";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID, createMockLlmProvider, type MockLlmBehavior } from "./mock-provider.js";
import { PROMPT_VERSION, buildExplanationPrompt } from "./prompt.js";

// ---------------------------------------------------------------- deterministic test doubles

const SESSION_A = "test-session-000000000001";
const SESSION_B = "test-session-000000000002";
/** What the application passes for a run built only from the committed synthetic demo samples. */
const AUTHORIZED = { syntheticDataAuthorized: true } as const;

class FakeClock implements AiClockPort {
  constructor(public ms: number = Date.parse("2026-11-30T10:00:00.000Z")) {}
  nowUtc(): string {
    return new Date(this.ms).toISOString();
  }
  advance(ms: number): void {
    this.ms += ms;
  }
  set(iso: string): void {
    this.ms = Date.parse(iso);
  }
}

interface FakeTimerEntry {
  readonly callback: () => void;
  readonly ms: number;
  cleared: boolean;
}

class FakeTimer implements AiTimerPort {
  readonly entries: FakeTimerEntry[] = [];
  setTimeout(callback: () => void, ms: number): unknown {
    const entry = { callback, ms, cleared: false };
    this.entries.push(entry);
    return entry;
  }
  clearTimeout(handle: unknown): void {
    (handle as FakeTimerEntry).cleared = true;
  }
  /** Fires every pending, uncleared timer. */
  fire(): void {
    for (const entry of this.entries) {
      if (entry.cleared) continue;
      entry.cleared = true;
      entry.callback();
    }
  }
  get pending(): number {
    return this.entries.filter((e) => !e.cleared).length;
  }
}

/** In-memory stand-in for the Application_Layer ExplanationRepo. */
class FakeStore implements ExplanationCachePort, ProviderCallQuotaPort {
  readonly records = new Map<string, ExplanationRecord>();
  readonly calls = new Map<string, number>();
  readonly unknownSessions = new Set<string>();
  gets = 0;
  puts = 0;

  private static slot(sessionId: string, key: ExplanationCacheKey): string {
    return [sessionId, key.evidenceHash, key.provider, key.model, key.promptVersion].join("|");
  }
  get(sessionId: DemoSessionId, key: ExplanationCacheKey): Promise<ExplanationRecord | undefined> {
    this.gets++;
    return Promise.resolve(this.records.get(FakeStore.slot(sessionId, key)));
  }
  put(sessionId: DemoSessionId, record: ExplanationRecord): Promise<Result<void, string>> {
    this.puts++;
    this.records.set(FakeStore.slot(sessionId, record.key), record);
    return Promise.resolve({ ok: true, value: undefined });
  }
  reserveProviderCall(
    sessionId: DemoSessionId,
    maxCallsPerSession: number,
  ): Promise<Result<{ readonly callsUsed: number }, ProviderCallQuotaErrorCode>> {
    if (this.unknownSessions.has(sessionId)) return Promise.resolve({ ok: false, error: "SESSION_NOT_FOUND" });
    const used = this.calls.get(sessionId) ?? 0;
    if (used >= maxCallsPerSession) return Promise.resolve({ ok: false, error: "AI_QUOTA_EXCEEDED" });
    this.calls.set(sessionId, used + 1);
    return Promise.resolve({ ok: true, value: { callsUsed: used + 1 } });
  }
}

/** Provider whose calls stay pending until the test resolves them. */
class ControlledProvider implements LlmProvider {
  readonly id = "stub-real";
  readonly model = "stub-model-1";
  readonly inner = createMockLlmProvider();
  readonly pending: { resolve: () => void; signal: LlmCallOptions["signal"] }[] = [];
  constructor(private readonly usage?: LlmResponse["usage"]) {}
  complete(request: LlmRequest, options?: LlmCallOptions): Promise<LlmResponse> {
    return new Promise<LlmResponse>((resolve, reject) => {
      this.pending.push({
        signal: options?.signal,
        resolve: () => {
          this.inner.complete(request).then(
            (r) => { resolve(this.usage === undefined ? { text: r.text } : { text: r.text, usage: this.usage }); },
            (e: unknown) => { reject(e instanceof Error ? e : new LlmProviderError("PROVIDER_ERROR")); },
          );
        },
      });
    });
  }
  resolveAll(): void {
    for (const p of this.pending.splice(0)) p.resolve();
  }
}

const LIMITS: GlobalAiLimits = { callsPerMinute: 100, maxConcurrent: 10, dailyCalls: 1000, dailyTokens: 10_000_000 };

function limiter(clock: AiClockPort, limits: Partial<GlobalAiLimits> = {}): GlobalAiLimiter {
  const created = createGlobalAiLimiter({ ...LIMITS, ...limits }, clock);
  if (!created.ok) throw new Error(created.error);
  return created.value;
}

interface Harness {
  readonly explainer: AiExplainer;
  readonly clock: FakeClock;
  readonly timer: FakeTimer;
  readonly store: FakeStore;
}

function harness(overrides: Partial<AiExplainerOptions> & { behavior?: MockLlmBehavior } = {}): Harness {
  const clock = new FakeClock();
  const timer = new FakeTimer();
  const store = new FakeStore();
  const { behavior, ...rest } = overrides;
  const created = createAiExplainer({
    provider: createMockLlmProvider(behavior === undefined ? {} : { behavior }),
    source: "Simulated_AI",
    clock,
    timer,
    cache: store,
    quota: store,
    ...rest,
  });
  if (!created.ok) throw new Error(created.error);
  return { explainer: created.value, clock, timer, store };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const r4 = r4Case();
const deterministicR4 = explainDeterministic(r4.anomaly, r4.run);

// ---------------------------------------------------------------- tests

describe("createAiExplainer configuration", () => {
  const base = (): AiExplainerOptions => {
    const store = new FakeStore();
    return { provider: createMockLlmProvider(), source: "Simulated_AI", clock: new FakeClock(), timer: new FakeTimer(), cache: store, quota: store };
  };

  it("rejects out-of-range options, AI without global limits and a mock labelled AI", () => {
    for (const bad of [
      { timeoutMs: 0 },
      { timeoutMs: 1.5 },
      { maxOutputTokens: 0 },
      { maxOutputTokens: 100_000 },
      { sessionQuota: 0 },
      { source: "AI" as const, globalLimiter: limiter(new FakeClock()) },
      { source: "Deterministic" as unknown as "AI" },
    ]) {
      expect(createAiExplainer({ ...base(), ...bad })).toEqual({ ok: false, error: "AI_EXPLAINER_CONFIG_INVALID" });
    }
    const real = new ControlledProvider();
    expect(createAiExplainer({ ...base(), provider: real, source: "AI" })).toEqual({ ok: false, error: "AI_EXPLAINER_CONFIG_INVALID" });
    expect(createAiExplainer({ ...base(), provider: real, source: "AI", globalLimiter: limiter(new FakeClock()) }).ok).toBe(true);
  });

  it("uses a session quota of 20 by default", () => {
    expect(DEFAULT_SESSION_PROVIDER_CALLS).toBe(20);
  });
});

describe("AI_Explainer success path", () => {
  it("returns the validated Simulated_AI Explanation and caches it", async () => {
    const h = harness();
    const before = structuredClone(r4.run);
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe("AI_ACCEPTED");
    expect(outcome.providerCalled).toBe(true);
    expect(outcome.explanation.source).toBe("Simulated_AI");
    expect(outcome.explanation.fallbackReason).toBeUndefined();
    expect(h.store.puts).toBe(1);
    expect(h.timer.pending).toBe(0);
    // Read-only: the Reconciliation_Result is unchanged (Requirement 10.8).
    expect(r4.run).toEqual(before);

    const hash = evidenceHash(r4.anomaly.evidence);
    if (!hash.ok) throw new Error(hash.error);
    const [record] = [...h.store.records.values()];
    expect(record?.key).toEqual({ evidenceHash: hash.value, provider: MOCK_PROVIDER_ID, model: MOCK_MODEL_ID, promptVersion: PROMPT_VERSION });
    expect(record?.createdAt).toBe("2026-11-30T10:00:00.000Z");
  });

  it("labels a real provider's Explanation as AI", async () => {
    const clock = new FakeClock();
    const store = new FakeStore();
    const provider = new ControlledProvider();
    const created = createAiExplainer({ provider, source: "AI", clock, timer: new FakeTimer(), cache: store, quota: store, globalLimiter: limiter(clock) });
    if (!created.ok) throw new Error(created.error);
    const pending = created.value.explain(SESSION_A, r4.anomaly, r4.run, AUTHORIZED);
    await settle();
    provider.resolveAll();
    const explanation = await pending;
    expect(explanation.source).toBe("AI");
    expect(explanation.fallbackReason).toBeUndefined();
  });
});

describe("AI_Explainer cache (Requirement 10.10)", () => {
  it("returns a cache hit without calling the provider or consuming quota", async () => {
    const provider = createMockLlmProvider();
    const h = harness({ provider });
    const first = await h.explainer.explain(SESSION_A, r4.anomaly, r4.run);
    const second = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(second.code).toBe("CACHE_HIT");
    expect(second.providerCalled).toBe(false);
    expect(second.explanation).toEqual(first);
    expect(provider.callCount).toBe(1);
    expect(h.store.calls.get(SESSION_A)).toBe(1);
  });

  it("never returns one session's cached Explanation to another session", async () => {
    const provider = createMockLlmProvider();
    const h = harness({ provider });
    await h.explainer.explain(SESSION_A, r4.anomaly, r4.run);
    const other = await h.explainer.explainWithOutcome(SESSION_B, r4.anomaly, r4.run);
    expect(other.code).toBe("AI_ACCEPTED");
    expect(provider.callCount).toBe(2);
    expect(h.store.calls.get(SESSION_B)).toBe(1);
  });

  it("re-checks a cached Explanation against the current statuses and falls back without a provider call when stale", async () => {
    const provider = createMockLlmProvider();
    const h = harness({ provider });
    await h.explainer.explain(SESSION_A, r4.anomaly, r4.run);
    const approved = resultOf([{ ...r4Match(r4.anomaly.evidence), status: "Manually_Reconciled" }], {
      [BANK_R4]: "Manually_Reconciled",
      [LEDGER_R4]: "Manually_Reconciled",
    });
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, approved);
    expect(outcome.code).toBe("CACHE_STALE");
    expect(outcome.providerCalled).toBe(false);
    expect(outcome.explanation).toEqual({ ...explainDeterministic(r4.anomaly, approved), fallbackReason: "EVIDENCE_MISMATCH" });
    expect(provider.callCount).toBe(1);
  });

  it("does not cache fallback Explanations", async () => {
    const h = harness({ behavior: { kind: "provider_error" } });
    await h.explainer.explain(SESSION_A, r4.anomaly, r4.run);
    expect(h.store.puts).toBe(0);
  });
});

describe("AI_Explainer session quota (Requirement 10.11)", () => {
  it("returns AI_QUOTA_EXCEEDED on the 21st provider call of a session", async () => {
    const provider = createMockLlmProvider();
    const h = harness({ provider });
    for (let i = 0; i < 20; i++) {
      // A different anomaly each time so the cache does not answer.
      const c = r4Case(`INV-1001 variant ${String(i)}`);
      expect((await h.explainer.explainWithOutcome(SESSION_A, c.anomaly, c.run)).code).toBe("AI_ACCEPTED");
    }
    const c = r4Case("INV-1001 variant 20");
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, c.anomaly, c.run);
    expect(outcome.code).toBe("AI_QUOTA_EXCEEDED");
    expect(outcome.providerCalled).toBe(false);
    expect(outcome.explanation).toEqual({ ...explainDeterministic(c.anomaly, c.run), fallbackReason: "AI_QUOTA_EXCEEDED" });
    expect(provider.callCount).toBe(20);
    // Another session still has its own quota.
    expect((await h.explainer.explainWithOutcome(SESSION_B, c.anomaly, c.run)).code).toBe("AI_ACCEPTED");
  });

  it("returns the deterministic Explanation without a fallback reason for an unknown session", async () => {
    const h = harness();
    h.store.unknownSessions.add(SESSION_A);
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe("SESSION_NOT_FOUND");
    expect(outcome.explanation).toEqual(deterministicR4);
  });

  it("rejects an invalid session ID before touching the cache", async () => {
    const h = harness();
    const outcome = await h.explainer.explainWithOutcome("short", r4.anomaly, r4.run);
    expect(outcome.code).toBe("SESSION_ID_INVALID");
    expect(outcome.explanation).toEqual(deterministicR4);
    expect(h.store.gets).toBe(0);
  });
});

describe("AI_Explainer Global_AI_Limits (Requirement 10.20)", () => {
  function realHarness(limits: Partial<GlobalAiLimits>, usage?: LlmResponse["usage"]) {
    const clock = new FakeClock();
    const store = new FakeStore();
    const provider = new ControlledProvider(usage);
    const global = limiter(clock, limits);
    const created = createAiExplainer({ provider, source: "AI", clock, timer: new FakeTimer(), cache: store, quota: store, globalLimiter: global });
    if (!created.ok) throw new Error(created.error);
    const explain = async (variant: number) => {
      const c = r4Case(`INV-1001 variant ${String(variant)}`);
      const pending = created.value.explainWithOutcome(SESSION_A, c.anomaly, c.run, AUTHORIZED);
      await settle();
      provider.resolveAll();
      return pending;
    };
    return { clock, store, provider, global, explainer: created.value, explain };
  }

  it("per minute: refuses the call over the limit and admits again after 60 seconds", async () => {
    const h = realHarness({ callsPerMinute: 2 });
    expect((await h.explain(1)).code).toBe("AI_ACCEPTED");
    expect((await h.explain(2)).code).toBe("AI_ACCEPTED");
    const refused = await h.explain(3);
    expect(refused.code).toBe("AI_GLOBAL_LIMIT_REACHED");
    expect(refused.explanation.fallbackReason).toBe("AI_GLOBAL_LIMIT_REACHED");
    expect(refused.providerCalled).toBe(false);
    // The globally refused request consumed no session quota.
    expect(h.store.calls.get(SESSION_A)).toBe(2);
    h.clock.advance(59_999);
    expect((await h.explain(4)).code).toBe("AI_GLOBAL_LIMIT_REACHED");
    h.clock.advance(1);
    expect((await h.explain(5)).code).toBe("AI_ACCEPTED");
  });

  it("concurrent: refuses while the limit of calls is in flight and admits once one settles", async () => {
    const h = realHarness({ maxConcurrent: 2 });
    const a = r4Case("INV-1001 a");
    const b = r4Case("INV-1001 b");
    const c = r4Case("INV-1001 c");
    const pa = h.explainer.explainWithOutcome(SESSION_A, a.anomaly, a.run, AUTHORIZED);
    const pb = h.explainer.explainWithOutcome(SESSION_A, b.anomaly, b.run, AUTHORIZED);
    await settle();
    expect(h.provider.pending).toHaveLength(2);
    expect((await h.explainer.explainWithOutcome(SESSION_A, c.anomaly, c.run, AUTHORIZED)).code).toBe("AI_GLOBAL_LIMIT_REACHED");
    h.provider.resolveAll();
    expect((await pa).code).toBe("AI_ACCEPTED");
    expect((await pb).code).toBe("AI_ACCEPTED");
    expect(h.global.usage().active).toBe(0);
    expect((await h.explain(9)).code).toBe("AI_ACCEPTED");
  });

  it("daily calls: refuses after the limit and resets at UTC midnight", async () => {
    const h = realHarness({ dailyCalls: 1 });
    h.clock.set("2026-11-30T23:59:00.000Z");
    expect((await h.explain(1)).code).toBe("AI_ACCEPTED");
    h.clock.set("2026-11-30T23:59:59.999Z");
    expect((await h.explain(2)).code).toBe("AI_GLOBAL_LIMIT_REACHED");
    h.clock.set("2026-12-01T00:00:00.000Z");
    expect((await h.explain(3)).code).toBe("AI_ACCEPTED");
  });

  it("daily tokens: counts reported usage, refuses when the next estimate would exceed the budget, resets at UTC midnight", async () => {
    const c = r4Case("INV-1001 variant 1");
    const built = buildExplanationPrompt(c.anomaly, c.run);
    if (!built.ok) throw new Error(built.error);
    const estimate = estimateRequestTokens(built.value);
    // Budget fits one estimate; the reported usage then leaves less than another estimate.
    const h = realHarness({ dailyTokens: estimate + 10 }, { inputTokens: 100, outputTokens: 50 });
    h.clock.set("2026-11-30T12:00:00.000Z");
    expect((await h.explain(1)).code).toBe("AI_ACCEPTED");
    expect(h.global.usage().tokensToday).toBe(150);
    expect((await h.explain(2)).code).toBe("AI_GLOBAL_LIMIT_REACHED");
    h.clock.set("2026-12-01T00:00:00.000Z");
    expect(h.global.usage().tokensToday).toBe(0);
    expect((await h.explain(3)).code).toBe("AI_ACCEPTED");
  });

  it("cancels the global reservation when the session quota refuses", async () => {
    const h = realHarness({});
    h.store.calls.set(SESSION_A, 20);
    expect((await h.explain(1)).code).toBe("AI_QUOTA_EXCEEDED");
    expect(h.global.usage()).toMatchObject({ active: 0, callsToday: 0, tokensToday: 0, callsInLastMinute: 0 });
  });
});

describe("AI_Explainer provider failures (Requirement 10.7)", () => {
  it("times out via the injected timer, aborts the provider and returns PROVIDER_TIMEOUT", async () => {
    const provider = createMockLlmProvider({ behavior: { kind: "timeout" } });
    let observedAbort = false;
    const spy: LlmProvider = {
      id: provider.id,
      model: provider.model,
      complete(request, options) {
        options?.signal?.addEventListener("abort", () => { observedAbort = true; }, { once: true });
        return provider.complete(request, options);
      },
    };
    const h = harness({ provider: spy, timeoutMs: 1234 });
    const pending = h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    await settle();
    expect(h.timer.entries.map((e) => e.ms)).toEqual([1234]);
    h.timer.fire();
    const outcome = await pending;
    expect(observedAbort).toBe(true);
    expect(outcome.code).toBe("PROVIDER_TIMEOUT");
    expect(outcome.providerCalled).toBe(true);
    expect(outcome.explanation).toEqual({ ...deterministicR4, fallbackReason: "PROVIDER_TIMEOUT" });
  });

  it("uses a 15,000 ms timeout by default", async () => {
    const h = harness({ behavior: { kind: "timeout" } });
    const pending = h.explainer.explain(SESSION_A, r4.anomaly, r4.run);
    await settle();
    expect(h.timer.entries.map((e) => e.ms)).toEqual([15_000]);
    h.timer.fire();
    await pending;
  });

  it("maps a provider rejection to PROVIDER_ERROR", async () => {
    const h = harness({ behavior: { kind: "provider_error" } });
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe("PROVIDER_ERROR");
    expect(outcome.explanation).toEqual({ ...deterministicR4, fallbackReason: "PROVIDER_ERROR" });
  });

  it("maps a synchronous throw to PROVIDER_ERROR and a malformed response to SCHEMA_INVALID", async () => {
    const throwing: LlmProvider = {
      id: "stub-throw",
      model: "m",
      complete() {
        throw new Error("boom");
      },
    };
    expect((await harness({ provider: throwing }).explainer.explain(SESSION_A, r4.anomaly, r4.run)).fallbackReason).toBe("PROVIDER_ERROR");
    const malformed: LlmProvider = {
      id: "stub-malformed",
      model: "m",
      complete() {
        return Promise.resolve({ text: 42 } as unknown as LlmResponse);
      },
    };
    expect((await harness({ provider: malformed }).explainer.explain(SESSION_A, r4.anomaly, r4.run)).fallbackReason).toBe("SCHEMA_INVALID");
  });
});

describe("AI_Explainer validator rejections (Requirement 10.6, 10.14, 10.15)", () => {
  const cases: readonly (readonly [string, MockLlmBehavior, string])[] = [
    ["invalid_json", { kind: "invalid_json" }, "SCHEMA_INVALID"],
    ["schema_invalid", { kind: "schema_invalid" }, "SCHEMA_INVALID"],
    ["citation_outside_evidence", { kind: "citation_outside_evidence" }, "CITATION_INVALID"],
    ["review_action_outside_list", { kind: "review_action_outside_list" }, "REVIEW_ACTION_INVALID"],
    ["evidence_mismatch", { kind: "evidence_mismatch", field: "amountDifference" }, "EVIDENCE_MISMATCH"],
    ["unsupported_amount", { kind: "unsupported_amount" }, "UNSUPPORTED_AMOUNT"],
    ["injection_echo", { kind: "injection_echo" }, "EVIDENCE_MISMATCH"],
  ];

  it.each(cases)("%s → deterministic Explanation with fallback %s", async (_name, behavior, code) => {
    const h = harness({ behavior });
    const before = structuredClone(r4.run);
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe(code);
    expect(outcome.explanation).toEqual({ ...deterministicR4, fallbackReason: code });
    expect(r4.run).toEqual(before);
    expect(h.store.puts).toBe(0);
  });
});

describe("AI_Explainer onRejection diagnostics (FB-AI-FIX-02)", () => {
  it("reports the closed mismatch category and keeps the fallback", async () => {
    const details: string[] = [];
    const h = harness({ behavior: { kind: "evidence_mismatch", field: "amountDifference" }, onRejection: (d) => details.push(d) });
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe("EVIDENCE_MISMATCH");
    expect(details).toEqual(["FACT_VALUE_EVIDENCE_AMOUNT_DIFFERENCE"]);
  });

  it("ignores a throwing hook and is not called for an accepted response", async () => {
    const thrower = harness({ behavior: { kind: "unsupported_amount" }, onRejection: () => { throw new Error("x"); } });
    expect((await thrower.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run)).code).toBe("UNSUPPORTED_AMOUNT");
    const details: string[] = [];
    const valid = harness({ onRejection: (d) => details.push(d) });
    expect((await valid.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run)).code).toBe("AI_ACCEPTED");
    expect(details).toEqual([]);
  });
});

// ---------------------------------------------------------------- FB-AI-REAL-01: real provider budget and data policy

/** Real-provider stand-in: answers at once with the mock's valid Explanation and reported token usage. */
class CountingProvider implements LlmProvider {
  readonly id = "stub-real";
  readonly model = "stub-model-1";
  calls = 0;
  readonly requests: LlmRequest[] = [];
  private readonly inner = createMockLlmProvider();
  constructor(private readonly mode: "valid" | "error" = "valid") {}
  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.calls++;
    this.requests.push(request);
    if (this.mode === "error") throw new LlmProviderError("PROVIDER_ERROR");
    const answer = await this.inner.complete(request);
    return { text: answer.text, usage: { inputTokens: 1_000, outputTokens: 300 } };
  }
}

function aiHarness(options: Partial<AiExplainerOptions> & { readonly limits?: Partial<GlobalAiLimits>; readonly provider?: CountingProvider } = {}) {
  const clock = new FakeClock();
  const store = new FakeStore();
  const { limits, provider = new CountingProvider(), ...rest } = options;
  const global = limiter(clock, limits);
  const created = createAiExplainer({ provider, source: "AI", clock, timer: new FakeTimer(), cache: store, quota: store, globalLimiter: global, ...rest });
  if (!created.ok) throw new Error(created.error);
  return { explainer: created.value, clock, store, global, provider };
}

const distinct = (n: number) => r4Case(`INV-1001 case ${String(n)}`);

describe("AI_Explainer synthetic-data policy (FB-AI-REAL-01)", () => {
  it("never sends data to a real provider unless the caller states it is authorized synthetic data", async () => {
    for (const context of [undefined, {}, { syntheticDataAuthorized: false }] as const) {
      const h = aiHarness();
      const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, context);
      expect(outcome.code).toBe("AI_DATA_NOT_AUTHORIZED");
      expect(outcome.providerCalled).toBe(false);
      expect(outcome.explanation).toEqual({ ...deterministicR4, fallbackReason: "AI_DATA_NOT_AUTHORIZED" });
      // Refused before the cache, the global limits and the session quota are touched.
      expect(h.provider.calls).toBe(0);
      expect(h.store.gets).toBe(0);
      expect(h.store.calls.get(SESSION_A)).toBeUndefined();
      expect(h.global.usage()).toMatchObject({ callsToday: 0, tokensToday: 0, active: 0 });
    }
  });

  it("calls the provider for authorized synthetic data", async () => {
    const h = aiHarness();
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED);
    expect(outcome.code).toBe("AI_ACCEPTED");
    expect(outcome.explanation.source).toBe("AI");
  });

  it("does not gate the Simulated_AI mock: nothing leaves the process", async () => {
    const outcome = await harness().explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run);
    expect(outcome.code).toBe("AI_ACCEPTED");
    expect(outcome.explanation.source).toBe("Simulated_AI");
  });
});

describe("AI_Explainer input budget (FB-AI-REAL-01)", () => {
  it("defaults the input budget to 3,000 tokens and a typical anomaly fits it", () => {
    expect(DEFAULT_MAX_INPUT_TOKENS).toBe(3_000);
    const built = buildExplanationPrompt(r4.anomaly, r4.run);
    if (!built.ok) throw new Error(built.error);
    expect(estimateInputTokens(built.value)).toBeGreaterThan(0);
    expect(estimateInputTokens(built.value)).toBeLessThanOrEqual(DEFAULT_MAX_INPUT_TOKENS);
  });

  it("estimates input tokens like the global reservation does: characters divided by 3, rounded up", () => {
    const request: LlmRequest = { promptVersion: PROMPT_VERSION, system: "a".repeat(10), user: "b".repeat(5), maxOutputTokens: 800, responseFormat: "json" };
    expect(estimateInputTokens(request)).toBe(5);
    expect(estimateRequestTokens(request)).toBe(5 + 800);
  });

  it("refuses an over-budget prompt before any global reservation, quota use or provider call", async () => {
    const h = aiHarness({ maxInputTokens: 100 });
    const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED);
    expect(outcome.code).toBe("AI_INPUT_TOO_LARGE");
    expect(outcome.providerCalled).toBe(false);
    expect(outcome.explanation).toEqual({ ...deterministicR4, fallbackReason: "AI_INPUT_TOO_LARGE" });
    expect(h.provider.calls).toBe(0);
    expect(h.store.calls.get(SESSION_A)).toBeUndefined();
    expect(h.global.usage()).toMatchObject({ callsToday: 0, tokensToday: 0 });
  });

  it("accepts a prompt exactly at the budget and refuses one token above it", async () => {
    const built = buildExplanationPrompt(r4.anomaly, r4.run);
    if (!built.ok) throw new Error(built.error);
    const exact = estimateInputTokens(built.value);
    expect((await aiHarness({ maxInputTokens: exact }).explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED)).code).toBe("AI_ACCEPTED");
    expect((await aiHarness({ maxInputTokens: exact - 1 }).explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED)).code).toBe("AI_INPUT_TOO_LARGE");
  });

  it("rejects an invalid input budget in the configuration", () => {
    const store = new FakeStore();
    const base = { provider: createMockLlmProvider(), source: "Simulated_AI" as const, clock: new FakeClock(), timer: new FakeTimer(), cache: store, quota: store };
    for (const maxInputTokens of [0, -1, 1.5, Number.NaN, 2_000_000]) {
      expect(createAiExplainer({ ...base, maxInputTokens })).toEqual({ ok: false, error: "AI_EXPLAINER_CONFIG_INVALID" });
    }
  });
});

describe("AI_Explainer effective limits under abuse (FB-AI-REAL-01)", () => {
  it("per session: exactly 10 provider calls, then AI_QUOTA_EXCEEDED, and the refused call is not counted globally", async () => {
    const h = aiHarness({ sessionQuota: 10 });
    for (let n = 1; n <= 10; n++) expect((await h.explainer.explainWithOutcome(SESSION_A, distinct(n).anomaly, distinct(n).run, AUTHORIZED)).code).toBe("AI_ACCEPTED");
    const refused = await h.explainer.explainWithOutcome(SESSION_A, distinct(11).anomaly, distinct(11).run, AUTHORIZED);
    expect(refused.code).toBe("AI_QUOTA_EXCEEDED");
    expect(refused.providerCalled).toBe(false);
    expect(h.provider.calls).toBe(10);
    expect(h.global.usage().callsToday).toBe(10);
  });

  it("retries count: failed provider calls use the session quota and the daily budget like successful ones", async () => {
    const h = aiHarness({ sessionQuota: 10, provider: new CountingProvider("error") });
    for (let n = 1; n <= 10; n++) {
      const outcome = await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED);
      expect(outcome.code).toBe("PROVIDER_ERROR");
    }
    expect((await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED)).code).toBe("AI_QUOTA_EXCEEDED");
    expect(h.provider.calls).toBe(10);
    expect(h.global.usage().callsToday).toBe(10);
    expect(h.store.puts).toBe(0);
  });

  it("repeating a request for the same anomaly after a success is served from the cache and costs nothing", async () => {
    const h = aiHarness({ sessionQuota: 10 });
    for (let n = 0; n < 25; n++) await h.explainer.explainWithOutcome(SESSION_A, r4.anomaly, r4.run, AUTHORIZED);
    expect(h.provider.calls).toBe(1);
    expect(h.global.usage().callsToday).toBe(1);
    expect(h.store.calls.get(SESSION_A)).toBe(1);
  });

  it("session creation does not raise the cap: 100 sessions share one daily budget of 100 calls", async () => {
    const h = aiHarness({ sessionQuota: 10, limits: { dailyCalls: 100, callsPerMinute: 10_000, dailyTokens: 10_000_000 } });
    let accepted = 0;
    let refused = 0;
    for (let session = 0; session < 40; session++) {
      const sid = `abuse-session-${String(session).padStart(12, "0")}`;
      for (let n = 1; n <= 10; n++) {
        const c = distinct(session * 100 + n);
        const outcome = await h.explainer.explainWithOutcome(sid, c.anomaly, c.run, AUTHORIZED);
        if (outcome.code === "AI_ACCEPTED") accepted++;
        else if (outcome.code === "AI_GLOBAL_LIMIT_REACHED") refused++;
      }
    }
    expect(accepted).toBe(100);
    expect(refused).toBe(300);
    expect(h.provider.calls).toBe(100);
  });

  it("concurrency: with a limit of 2, five simultaneous requests start exactly two provider calls", async () => {
    const clock = new FakeClock();
    const store = new FakeStore();
    const provider = new ControlledProvider({ inputTokens: 1_000, outputTokens: 300 });
    const created = createAiExplainer({
      provider,
      source: "AI",
      clock,
      timer: new FakeTimer(),
      cache: store,
      quota: store,
      globalLimiter: limiter(clock, { maxConcurrent: 2 }),
      sessionQuota: 10,
    });
    if (!created.ok) throw new Error(created.error);
    const all = [1, 2, 3, 4, 5].map((n) => created.value.explainWithOutcome(SESSION_A, distinct(n).anomaly, distinct(n).run, AUTHORIZED));
    await settle();
    expect(provider.pending).toHaveLength(2);
    provider.resolveAll();
    const codes = (await Promise.all(all)).map((outcome) => outcome.code).sort();
    expect(codes).toEqual(["AI_ACCEPTED", "AI_ACCEPTED", "AI_GLOBAL_LIMIT_REACHED", "AI_GLOBAL_LIMIT_REACHED", "AI_GLOBAL_LIMIT_REACHED"]);
    // The three refused requests used no session quota.
    expect(store.calls.get(SESSION_A)).toBe(2);
  });

  it("a burst on one session cannot pass its quota: 20 parallel requests with a quota of 10 call the provider 10 times", async () => {
    const h = aiHarness({ sessionQuota: 10, limits: { maxConcurrent: 100, callsPerMinute: 10_000 } });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_unused, i) => h.explainer.explainWithOutcome(SESSION_A, distinct(i + 1).anomaly, distinct(i + 1).run, AUTHORIZED)),
    );
    expect(results.filter((outcome) => outcome.code === "AI_ACCEPTED")).toHaveLength(10);
    expect(results.filter((outcome) => outcome.code === "AI_QUOTA_EXCEEDED")).toHaveLength(10);
    expect(h.provider.calls).toBe(10);
  });

  it("counters live in process memory: a new limiter, as after a restart, starts again from zero", async () => {
    const first = aiHarness({ limits: { dailyCalls: 1 } });
    expect((await first.explainer.explainWithOutcome(SESSION_A, distinct(1).anomaly, distinct(1).run, AUTHORIZED)).code).toBe("AI_ACCEPTED");
    expect((await first.explainer.explainWithOutcome(SESSION_A, distinct(2).anomaly, distinct(2).run, AUTHORIZED)).code).toBe("AI_GLOBAL_LIMIT_REACHED");
    const restarted = aiHarness({ limits: { dailyCalls: 1 } });
    expect(restarted.global.usage().callsToday).toBe(0);
    expect((await restarted.explainer.explainWithOutcome(SESSION_A, distinct(2).anomaly, distinct(2).run, AUTHORIZED)).code).toBe("AI_ACCEPTED");
  });
});