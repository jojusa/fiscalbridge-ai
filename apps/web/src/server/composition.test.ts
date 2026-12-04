import { readFileSync } from "node:fs";
import type { AiTimerPort } from "@fiscalbridge/anomaly-analysis";
import { DemoSessionIdSchema, RecordIdSchema, validate, type MovementSource } from "@fiscalbridge/financial-contracts";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_ENV_KEYS,
  SESSION_ID_BYTES,
  createAppContainer,
  createCryptoIdGenerator,
  parseAiMode,
  type AppContainer,
  type AppEnv,
  type RandomSource,
} from "./composition";
import { LOG_FIELDS, createLogger, type LogEntry } from "./logger";

/*
 * Unit tests of the composition root (task 12.3): AI_Mode selection, the
 * environment variables read, the crypto ID generator and the allowlisting
 * logger. No test opens a network connection: real mode is only configured
 * (local base URL, fetch stubbed to fail), never called.
 */

const NOW = "2026-12-01T08:00:00.000Z";
const API_KEY = "fb-test-secret-key-7f3a9c";
const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
/** Timer that never fires: the Mock_LLM_Provider answers immediately. */
const NEVER: AiTimerPort = { setTimeout: () => undefined, clearTimeout: () => undefined };

const GLOBAL_LIMITS: AppEnv = {
  AI_GLOBAL_CALLS_PER_MINUTE: "10",
  AI_GLOBAL_MAX_CONCURRENT: "2",
  AI_GLOBAL_DAILY_CALLS: "100",
  AI_GLOBAL_DAILY_TOKENS: "200000",
};

const REAL_PROVIDER: AppEnv = {
  FISCALBRIDGE_LLM_BASE_URL: "http://127.0.0.1:9/v1",
  FISCALBRIDGE_LLM_MODEL: "demo-model-1",
  FISCALBRIDGE_LLM_API_KEY: API_KEY,
};

/** Variables the composition root must never read. */
const FOREIGN_ENV: AppEnv = {
  OPENAI_API_KEY: "foreign-openai-key",
  OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
  ANTHROPIC_API_KEY: "foreign-anthropic-key",
  AWS_SECRET_ACCESS_KEY: "foreign-aws-secret",
  DATABASE_URL: "postgres://USER:PASSWORD@localhost:55432/DATABASE",
  HOME: "/home/demo",
};

interface Built {
  readonly container: AppContainer;
  readonly lines: readonly string[];
  readonly entries: readonly Record<string, unknown>[];
}

function build(env: AppEnv): Built {
  const lines: string[] = [];
  const logger = createLogger({
    now: () => NOW,
    write: (line) => {
      lines.push(line);
    },
  });
  const container = createAppContainer({ env, logger, timer: NEVER });
  return {
    container,
    lines,
    get entries() {
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

function codes(built: Built): string[] {
  return built.entries.flatMap((entry) => (typeof entry.code === "string" ? [entry.code] : []));
}

function sample(source: MovementSource): Uint8Array {
  return readFileSync(new URL(`../../public/samples/${source}.csv`, import.meta.url));
}

function defaultProfile(bytes: Uint8Array, source: MovementSource): unknown {
  const parsed = readCsv(bytes, ",");
  if (!parsed.ok) throw new Error(`${source}: readCsv failed with ${parsed.error}`);
  return proposeProfileAndMapping(parsed.value.header.fields, source).profile;
}

/** Runs the demo flow through the container facade and explains one Amount_Difference Anomaly. */
async function explainOneAnomaly(container: AppContainer) {
  const session = await container.useCases.createSession();
  if (!session.ok) throw new Error(`createSession failed: ${session.error}`);
  const sessionId = session.value.sessionId;
  const importIds: Record<MovementSource, string> = { bank: "", ledger: "" };
  for (const source of ["bank", "ledger"] as const) {
    const bytes = sample(source);
    const imported = await container.useCases.importMovements({
      sessionId,
      source,
      bytes,
      profile: defaultProfile(bytes, source),
      accountScopeId: ACCOUNT_SCOPE_ID,
    });
    if (!imported.ok) throw new Error(`importMovements(${source}) failed: ${imported.error}`);
    importIds[source] = imported.value.importId;
  }
  const run = await container.useCases.createRun({
    sessionId,
    bankImportId: importIds.bank,
    ledgerImportId: importIds.ledger,
    idempotencyKey: globalThis.crypto.randomUUID(),
  });
  if (!run.ok) throw new Error(`createRun failed: ${run.error}`);
  const runId = run.value.run.runId;
  const anomalies = await container.useCases.listAnomalies({ sessionId, runId, query: { types: ["Amount_Difference"] } });
  if (!anomalies.ok) throw new Error(`listAnomalies failed: ${anomalies.error}`);
  const first = anomalies.value.page.rows[0];
  if (first === undefined) throw new Error("the demo has no Amount_Difference Anomaly");
  const explained = await container.useCases.requestExplanation({ sessionId, runId, anomalyId: first.anomalyId });
  if (!explained.ok) throw new Error(`requestExplanation failed: ${explained.error}`);
  return explained.value;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI_Mode selection", () => {
  it("defaults to deterministic when AI_MODE is unset or blank, with no explainer", async () => {
    for (const env of [{}, { AI_MODE: "" }, { AI_MODE: "   " }]) {
      const built = build(env);
      expect(built.container.aiMode).toBe("deterministic");
      expect(built.container.explainer).toBeNull();
      expect(codes(built)).toEqual(["AI_MODE_SELECTED"]);
    }
    const explained = await explainOneAnomaly(build({}).container);
    expect(explained.source).toBe("Deterministic");
    expect(explained.fallbackReason).toBeUndefined();
  });

  it("parses only the three known modes, case-sensitively", () => {
    expect(parseAiMode(undefined)).toEqual({ mode: "deterministic", invalid: false });
    expect(parseAiMode(" simulated ")).toEqual({ mode: "simulated", invalid: false });
    expect(parseAiMode("real")).toEqual({ mode: "real", invalid: false });
    expect(parseAiMode("Simulated")).toEqual({ mode: "deterministic", invalid: true });
  });

  it("falls back to deterministic and logs AI_MODE_INVALID for an unknown AI_MODE", () => {
    const built = build({ AI_MODE: "openai" });
    expect(built.container.aiMode).toBe("deterministic");
    expect(built.container.explainer).toBeNull();
    expect(codes(built)).toEqual(["AI_MODE_INVALID", "AI_MODE_SELECTED"]);
    expect(built.entries.at(-1)?.outcomeCode).toBe("DETERMINISTIC");
  });

  it("uses the Mock_LLM_Provider in simulated mode: explanations carry source Simulated_AI", async () => {
    const built = build({ AI_MODE: "simulated" });
    expect(built.container.aiMode).toBe("simulated");
    expect(built.container.explainer).not.toBeNull();
    const explained = await explainOneAnomaly(built.container);
    expect(explained.source).toBe("Simulated_AI");
    expect(explained.fallbackReason).toBeUndefined();
  });

  it("keeps real mode disabled without AI_REAL_PROVIDER_ENABLED=true", () => {
    for (const enabled of [undefined, "false", "TRUE", "1"]) {
      const built = build({ AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: enabled, ...REAL_PROVIDER, ...GLOBAL_LIMITS });
      expect(built.container.aiMode).toBe("deterministic");
      expect(built.container.explainer).toBeNull();
      const notConfigured = built.entries.find((entry) => entry.code === "AI_REAL_PROVIDER_NOT_CONFIGURED");
      expect(notConfigured?.outcomeCode).toBe("AI_REAL_PROVIDER_DISABLED");
    }
  });

  it("requires every AI_GLOBAL_* limit as a positive integer before enabling real mode", () => {
    const cases: readonly [AppEnv, string][] = [
      [{}, "AI_GLOBAL_LIMITS_MISSING"],
      [{ ...GLOBAL_LIMITS, AI_GLOBAL_DAILY_TOKENS: "" }, "AI_GLOBAL_LIMITS_MISSING"],
      [{ ...GLOBAL_LIMITS, AI_GLOBAL_MAX_CONCURRENT: "0" }, "AI_GLOBAL_LIMITS_INVALID"],
      [{ ...GLOBAL_LIMITS, AI_GLOBAL_CALLS_PER_MINUTE: "1.5" }, "AI_GLOBAL_LIMITS_INVALID"],
      [{ ...GLOBAL_LIMITS, AI_GLOBAL_DAILY_CALLS: "-3" }, "AI_GLOBAL_LIMITS_INVALID"],
    ];
    for (const [limits, reason] of cases) {
      const built = build({ AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...REAL_PROVIDER, ...limits });
      expect(built.container.aiMode).toBe("deterministic");
      const notConfigured = built.entries.find((entry) => entry.code === "AI_REAL_PROVIDER_NOT_CONFIGURED");
      expect(notConfigured?.outcomeCode).toBe(reason);
    }
  });

  it("requires the FISCALBRIDGE_LLM_* values before enabling real mode", () => {
    const cases: readonly [AppEnv, string][] = [
      [{ ...REAL_PROVIDER, FISCALBRIDGE_LLM_API_KEY: "" }, "AI_REAL_PROVIDER_NOT_CONFIGURED"],
      [{ ...REAL_PROVIDER, FISCALBRIDGE_LLM_MODEL: undefined }, "AI_REAL_PROVIDER_NOT_CONFIGURED"],
      [{ ...REAL_PROVIDER, FISCALBRIDGE_LLM_BASE_URL: "http://llm.example.invalid/v1" }, "LLM_BASE_URL_INVALID"],
    ];
    for (const [provider, reason] of cases) {
      const built = build({ AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...GLOBAL_LIMITS, ...provider });
      expect(built.container.aiMode).toBe("deterministic");
      expect(built.container.explainer).toBeNull();
      const notConfigured = built.entries.find((entry) => entry.code === "AI_REAL_PROVIDER_NOT_CONFIGURED");
      expect(notConfigured?.outcomeCode).toBe(reason);
    }
  });

  it("selects real mode only when fully configured, without calling the provider", () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("no network call is allowed in this test");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const built = build({ AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...REAL_PROVIDER, ...GLOBAL_LIMITS });
    expect(built.container.aiMode).toBe("real");
    expect(built.container.explainer).not.toBeNull();
    expect(codes(built)).toEqual(["AI_MODE_SELECTED"]);
    expect(built.entries.at(-1)?.outcomeCode).toBe("REAL");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("environment access", () => {
  /** An env Proxy that records every key read and every enumeration attempt. */
  function recordingEnv(values: AppEnv): { readonly env: AppEnv; readonly reads: Set<string> } {
    const reads = new Set<string>();
    const env = new Proxy(values, {
      get(target, key, receiver) {
        if (typeof key === "string") reads.add(key);
        return Reflect.get(target, key, receiver) as unknown;
      },
      has(target, key) {
        if (typeof key === "string") reads.add(key);
        return Reflect.has(target, key);
      },
      ownKeys(target) {
        reads.add("<enumeration>");
        return Reflect.ownKeys(target);
      },
    });
    return { env, reads };
  }

  const allowed: ReadonlySet<string> = new Set(ALLOWED_ENV_KEYS);
  const everything: AppEnv = { ...FOREIGN_ENV, ...REAL_PROVIDER, ...GLOBAL_LIMITS, AI_REAL_PROVIDER_ENABLED: "true" };

  it("reads only allowlisted variables in every mode", () => {
    for (const mode of ["deterministic", "simulated", "real", "bogus", undefined]) {
      const { env, reads } = recordingEnv({ ...everything, AI_MODE: mode });
      build(env);
      expect([...reads].filter((key) => !allowed.has(key))).toEqual([]);
      expect(reads.has("OPENAI_API_KEY")).toBe(false);
      expect(reads.has("DATABASE_URL")).toBe(false);
    }
  });

  it("does not read FISCALBRIDGE_LLM_* unless real mode is enabled and the limits are valid", () => {
    const scenarios: readonly AppEnv[] = [
      { ...everything, AI_MODE: "deterministic" },
      { ...everything, AI_MODE: "simulated" },
      { ...everything, AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "false" },
      { ...everything, AI_MODE: "real", AI_GLOBAL_DAILY_CALLS: "" },
    ];
    for (const values of scenarios) {
      const { env, reads } = recordingEnv(values);
      build(env);
      expect([...reads].filter((key) => key.startsWith("FISCALBRIDGE_LLM_"))).toEqual([]);
    }
  });

  it("derives Secure cookies from NODE_ENV=production only", () => {
    expect(build({ NODE_ENV: "production" }).container.secureCookies).toBe(true);
    expect(build({ NODE_ENV: "development" }).container.secureCookies).toBe(false);
    expect(build({}).container.secureCookies).toBe(false);
  });
  it("drops Secure in production only for FISCALBRIDGE_INSECURE_COOKIES=true exactly, and logs it", () => {
    for (const value of [undefined, "", "false", "TRUE", "1", "yes", " true "]) {
      const built = build({ NODE_ENV: "production", FISCALBRIDGE_INSECURE_COOKIES: value });
      // presentValue trims, so " true " counts as `true`.
      expect(built.container.secureCookies, String(value)).toBe(value !== " true ");
    }
    const insecure = build({ NODE_ENV: "production", FISCALBRIDGE_INSECURE_COOKIES: "true" });
    expect(insecure.container.secureCookies).toBe(false);
    expect(insecure.container.production).toBe(true);
    expect(insecure.lines.some((line) => line.includes('"code":"INSECURE_COOKIES_ENABLED"'))).toBe(true);
    expect(build({ NODE_ENV: "development", FISCALBRIDGE_INSECURE_COOKIES: "true" }).container.secureCookies).toBe(false);
  });
});

describe("crypto ID generator", () => {
  it("draws 43-character base64url session IDs (256 bits) that never repeat", () => {
    const ids = createCryptoIdGenerator();
    const drawn = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const id = ids.sessionId();
      expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(validate(DemoSessionIdSchema, id).ok).toBe(true);
      drawn.add(id);
    }
    expect(drawn.size).toBe(1000);
  });

  it("requests 32 random bytes per session ID and encodes them losslessly", () => {
    const requested: number[] = [];
    const fake: RandomSource = {
      getRandomValues(array: Uint8Array): Uint8Array {
        requested.push(array.length);
        array.fill(0xff);
        return array;
      },
      randomUUID: () => "00000000-0000-4000-8000-000000000001",
    };
    const id = createCryptoIdGenerator(fake).sessionId();
    expect(requested).toEqual([SESSION_ID_BYTES]);
    expect(SESSION_ID_BYTES * 8).toBeGreaterThanOrEqual(128);
    // 256 one-bits: 42 full base64url digits ("_" = 63) plus 4 bits padded with zeros ("8" = 60).
    expect(id).toBe("_".repeat(42) + "8");
  });

  it("draws record IDs that satisfy RecordIdSchema", () => {
    const ids = createCryptoIdGenerator();
    const drawn = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const id = ids.recordId();
      expect(validate(RecordIdSchema, id).ok).toBe(true);
      drawn.add(id);
    }
    expect(drawn.size).toBe(100);
  });
});

describe("logger", () => {
  it("writes only allowlisted fields with valid shapes", () => {
    const lines: string[] = [];
    const logger = createLogger({
      now: () => NOW,
      write: (line) => {
        lines.push(line);
      },
    });
    const entry = {
      level: "warn",
      action: "configure_ai",
      code: "AI_REAL_PROVIDER_NOT_CONFIGURED",
      outcomeCode: "not a code",
      actor: "a".repeat(64),
      entityIds: ["run-1", "imp-2"],
      runVersion: 3,
      apiKey: API_KEY,
      message: `key=${API_KEY}`,
      cookie: "fb_session=abc",
      prompt: "Explain this",
    } as LogEntry;
    logger.log(entry);
    logger.log({ code: API_KEY, action: API_KEY, entityIds: ["ok-1", "bad id"] });
    expect(lines).toHaveLength(2);
    const [first, second] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(first).toEqual({
      level: "warn",
      timestamp: NOW,
      actor: "a".repeat(64),
      action: "configure_ai",
      entityIds: ["run-1", "imp-2"],
      runVersion: 3,
      code: "AI_REAL_PROVIDER_NOT_CONFIGURED",
    });
    expect(second).toEqual({ level: "info", timestamp: NOW });
    for (const line of lines) expect(line).not.toContain(API_KEY);
  });

  it("never logs the API key or a non-allowlisted field during configuration", () => {
    const envs: readonly AppEnv[] = [
      { AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...REAL_PROVIDER, ...GLOBAL_LIMITS },
      { AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...REAL_PROVIDER },
      { AI_MODE: "real", AI_REAL_PROVIDER_ENABLED: "true", ...GLOBAL_LIMITS, ...REAL_PROVIDER, FISCALBRIDGE_LLM_BASE_URL: `https://${API_KEY}@llm.example.invalid` },
      { AI_MODE: API_KEY },
    ];
    const allowedFields: ReadonlySet<string> = new Set(LOG_FIELDS);
    for (const env of envs) {
      const built = build(env);
      expect(built.lines.length).toBeGreaterThan(0);
      for (const line of built.lines) expect(line).not.toContain(API_KEY);
      for (const entry of built.entries) {
        expect(Object.keys(entry).filter((key) => !allowedFields.has(key))).toEqual([]);
      }
    }
  });
});

describe("session sweeper", () => {
  it("starts once and sweeps without throwing", async () => {
    const { container } = build({});
    const stop = container.startSessionSweeper({ intervalMs: 60_000 });
    expect(container.startSessionSweeper()).toBe(stop);
    stop();
    await expect(container.sweepOnce()).resolves.toBeUndefined();
  });

});
