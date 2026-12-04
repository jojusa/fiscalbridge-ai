import "server-only";

import {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_MAX_INPUT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_SESSION_PROVIDER_CALLS,
  MAX_AI_INPUT_TOKENS,
  MAX_AI_TIMEOUT_MS,
  createAiExplainer,
  createGlobalAiLimiter,
  createMockLlmProvider,
  type AiExplainer,
  type AiTimerPort,
  type GlobalAiLimits,
  type LlmProvider,
} from "@fiscalbridge/anomaly-analysis";
import { DEFAULT_CURRENCY_TABLE, MAX_LLM_OUTPUT_TOKENS, err, ok, type CurrencyTable, type Result } from "@fiscalbridge/financial-contracts";
import {
  KeyedMutex,
  approveMatch,
  createRun,
  createSession,
  deleteSessionData,
  exportRun,
  getDashboard,
  getImport,
  getMatchDetail,
  getRun,
  importMovements,
  listAnomalies,
  listMatches,
  listMovements,
  listPendingMovements,
  listRuns,
  reclaimIdleSession,
  rejectMatch,
  requestExplanation,
  reverseMatch,
  sweepExpiredSessions,
  touchSession,
  type ClockPort,
  type IdGeneratorPort,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter, type CapacityLimits, type InMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";
import {
  OPENAI_COMPATIBLE_ENV_KEYS,
  createOpenAiCompatibleProvider,
  readOpenAiCompatibleConfig,
  type OpenAiCompatibleConfigErrorCode,
} from "./ai/openai-adapter";
import { createSyntheticDataPolicy } from "./ai/synthetic-data-policy";
import { createLogger, type AppLogger } from "./logger";
import { SESSION_POLICY_ENV_KEYS, readSessionPolicy, type SessionPolicy } from "./session-policy";

/*
 * Composition root of the Web_App (design "Runtime composition", §6, §7, §8;
 * Requirements 10.2, 10.3, 10.16, 10.17, 14.1, 16.2).
 *
 * The only place that instantiates adapters and wires them into the
 * Application_Layer use cases. Route handlers and server components call
 * `getAppContainer().useCases.*` with request inputs only; the Ports are
 * already applied. Components never do Money arithmetic or status derivation
 * (Requirement 1.5): they render use case outputs.
 *
 * Wiring:
 *   - Persistence: one In_Memory_Adapter per process with the default
 *     Capacity_Limits (100 sessions, 500,000 movements, 256 MiB). Single
 *     process, lost on restart (Requirements 8.13, 15.4). No environment
 *     variable overrides the limits: none is listed in `.env.example`.
 *   - Clock_Port: system clock (`new Date().toISOString()`).
 *   - ID_Generator_Port: Web Crypto. Session IDs carry 256 random bits
 *     (32 bytes, base64url, 43 characters; Requirement 14.1 asks for ≥128);
 *     record IDs are random UUIDs.
 *   - Currency_Table: the contracts default (COP 2, USD 2, EUR 2, JPY 0,
 *     KWD 3), fixed for the process.
 *   - One KeyedMutex per process, shared by every decision use case, so the
 *     state changes of one run are serialized (Requirement 8.13).
 *
 * AI_Mode (Requirements 10.3, 10.16, 10.17; financial invariant 10):
 *   - `AI_MODE` unset or blank → `deterministic`. Any value other than
 *     `deterministic`, `simulated` or `real` → `deterministic` and the code
 *     AI_MODE_INVALID is logged.
 *   - `deterministic` → no LLM_Provider is created; explanations come from
 *     `explainDeterministic` (explainer `null`).
 *   - `simulated` → Mock_LLM_Provider, Explanation_Source `Simulated_AI`.
 *     The Mock_LLM_Provider is created only in this mode. No Global_AI_Limits
 *     limiter: Requirement 10.20 limits real calls; the session quota of 20
 *     calls still applies.
 *   - `real` → the OpenAI_Compatible_Adapter, only when
 *     AI_REAL_PROVIDER_ENABLED is exactly `true`, every AI_GLOBAL_* limit is a
 *     positive integer and FISCALBRIDGE_LLM_BASE_URL, _MODEL and _API_KEY are
 *     set and valid. Otherwise `deterministic` and the code
 *     AI_REAL_PROVIDER_NOT_CONFIGURED is logged, with the specific reason as
 *     the outcome code (never a value). The FISCALBRIDGE_LLM_* variables are
 *     read only after the enablement flag and the limits passed.
 *     Budget (FB-AI-REAL-01): AI_SESSION_MAX_CALLS (provider calls per
 *     Demo_Session, default 10 in real mode) and AI_MAX_INPUT_TOKENS (estimated
 *     input per call, default 3,000) are read with the limits; a value that is
 *     set but not a valid positive integer in range keeps real mode off
 *     (AI_SESSION_MAX_CALLS_INVALID, AI_MAX_INPUT_TOKENS_INVALID), so a typo can
 *     never loosen a limit. AI_REASONING_EFFORT and AI_MAX_OUTPUT_TOKENS reach the
 *     adapter. Real inference is limited to the committed synthetic samples by
 *     the data policy (`ai/synthetic-data-policy.ts`), which this root hands to
 *     the explanation use case; visitor imports stay local. All counters are
 *     process memory: a restart resets them to zero.
 *   The effective mode is `aiMode`; the UI uses it for the "Simulated AI"
 *   banner (Requirement 11.14).
 *
 * Environment (steering "tech", Requirement 10.18): only the keys in
 * ALLOWED_ENV_KEYS are read, from the `env` object passed in (process.env in
 * production, a plain object in tests). No generic vendor variable,
 * credential file or CLI configuration is consulted. DATABASE_URL is P1 and
 * not read in P0.
 *
 * Session cookie (Requirement 14.1): `Secure` whenever NODE_ENV is
 * `production`. Only FISCALBRIDGE_INSECURE_COOKIES=true (exact value) drops
 * it, for a production build served over plain HTTP on a non-loopback host;
 * the choice is logged once as INSECURE_COOKIES_ENABLED. Browsers accept
 * Secure cookies from http://localhost and http://127.0.0.1, so the local
 * build and the E2E suite need no override.
 *
 * Logging (Requirement 16.2): only through `logger.ts`, which writes
 * allowlisted fields and error codes; configuration values are never logged.
 */

/** Effective explanation mode. */
export type AiMode = "deterministic" | "simulated" | "real";

export const AI_MODES: readonly AiMode[] = Object.freeze(["deterministic", "simulated", "real"]);

/** Global_AI_Limits variables (names from `.env.example`). */
export const AI_GLOBAL_ENV_KEYS = [
  "AI_GLOBAL_CALLS_PER_MINUTE",
  "AI_GLOBAL_MAX_CONCURRENT",
  "AI_GLOBAL_DAILY_CALLS",
  "AI_GLOBAL_DAILY_TOKENS",
] as const;

/** Per-session and per-call budget variables (FB-AI-REAL-01). */
export const AI_BUDGET_ENV_KEYS = ["AI_SESSION_MAX_CALLS", "AI_MAX_INPUT_TOKENS"] as const;

/** Provider calls per Demo_Session in real mode when AI_SESSION_MAX_CALLS is unset. */
export const DEFAULT_REAL_SESSION_CALLS = 10;
/** Estimated input tokens per call in real mode when AI_MAX_INPUT_TOKENS is unset. */
export const DEFAULT_REAL_MAX_INPUT_TOKENS = DEFAULT_MAX_INPUT_TOKENS;
/** Largest AI_SESSION_MAX_CALLS. */
export const MAX_AI_SESSION_CALLS = 1_000;

/** Every environment variable the composition root may read. */
export const ALLOWED_ENV_KEYS = [
  "NODE_ENV",
  "FISCALBRIDGE_INSECURE_COOKIES",
  ...SESSION_POLICY_ENV_KEYS,
  "AI_MODE",
  "AI_REAL_PROVIDER_ENABLED",
  ...OPENAI_COMPATIBLE_ENV_KEYS,
  ...AI_GLOBAL_ENV_KEYS,
  ...AI_BUDGET_ENV_KEYS,
] as const;

export type AllowedEnvKey = (typeof ALLOWED_ENV_KEYS)[number];

export type AppEnv = Readonly<Record<string, string | undefined>>;

/** Interval between Session_TTL sweeper passes (one minute: the TTL can be as short as 5 minutes). */
export const SESSION_SWEEP_INTERVAL_MS = 60 * 1000;
/** Most sweeper passes per tick (each pass erases at most 100 sessions). */
const MAX_SWEEP_PASSES_PER_TICK = 10;
/** Random bytes per Demo_Session ID: 256 bits. */
export const SESSION_ID_BYTES = 32;

/** Reason codes logged as `outcomeCode` with AI_REAL_PROVIDER_NOT_CONFIGURED. */
export type RealProviderReasonCode =
  | "AI_REAL_PROVIDER_DISABLED"
  | "AI_GLOBAL_LIMITS_MISSING"
  | "AI_GLOBAL_LIMITS_INVALID"
  | "AI_EXPLAINER_CONFIG_INVALID"
  | AiBudgetErrorCode
  | OpenAiCompatibleConfigErrorCode;

// ---------------------------------------------------------------- environment

function readEnv(env: AppEnv, key: AllowedEnvKey): string | undefined {
  return env[key];
}

function presentValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  return text === "" ? undefined : text;
}

/** Copy of `env` holding only `keys`, so callees cannot read anything else. */
function pickEnv(env: AppEnv, keys: readonly AllowedEnvKey[]): AppEnv {
  const picked: Record<string, string | undefined> = {};
  for (const key of keys) picked[key] = readEnv(env, key);
  return Object.freeze(picked);
}

const POSITIVE_INTEGER = /^[0-9]{1,15}$/;

/** Strict positive decimal integer, or undefined. */
function positiveInteger(text: string, max: number): number | undefined {
  if (!POSITIVE_INTEGER.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : undefined;
}

type AiModeRead = { readonly mode: AiMode; readonly invalid: boolean };

/** AI_MODE: unset or blank → deterministic; unknown → deterministic, flagged invalid. */
export function parseAiMode(raw: string | undefined): AiModeRead {
  const text = presentValue(raw);
  if (text === undefined) return { mode: "deterministic", invalid: false };
  const known = AI_MODES.find((mode) => mode === text);
  return known === undefined ? { mode: "deterministic", invalid: true } : { mode: known, invalid: false };
}

/** Global_AI_Limits from the AI_GLOBAL_* variables; every value must be a positive integer. */
export function readGlobalAiLimits(env: AppEnv): Result<GlobalAiLimits, "AI_GLOBAL_LIMITS_MISSING" | "AI_GLOBAL_LIMITS_INVALID"> {
  const raw = AI_GLOBAL_ENV_KEYS.map((key) => presentValue(readEnv(env, key)));
  if (raw.some((value) => value === undefined)) return err("AI_GLOBAL_LIMITS_MISSING");
  const values = raw.map((value) => positiveInteger(value ?? "", Number.MAX_SAFE_INTEGER));
  const [callsPerMinute, maxConcurrent, dailyCalls, dailyTokens] = values;
  if (callsPerMinute === undefined || maxConcurrent === undefined || dailyCalls === undefined || dailyTokens === undefined) {
    return err("AI_GLOBAL_LIMITS_INVALID");
  }
  return ok(Object.freeze({ callsPerMinute, maxConcurrent, dailyCalls, dailyTokens }));
}

/** Per-session call quota and per-call input budget. */
export interface AiBudget {
  readonly sessionCalls: number;
  readonly maxInputTokens: number;
}

export type AiBudgetErrorCode = "AI_SESSION_MAX_CALLS_INVALID" | "AI_MAX_INPUT_TOKENS_INVALID";

/**
 * AI_SESSION_MAX_CALLS (1..MAX_AI_SESSION_CALLS) and AI_MAX_INPUT_TOKENS (1..MAX_AI_INPUT_TOKENS).
 * An unset or blank variable takes its default; a set variable that is not a plain positive
 * integer in range is an error, never silently replaced.
 */
export function readAiBudget(env: AppEnv, defaults: AiBudget): Result<AiBudget, AiBudgetErrorCode> {
  const rawCalls = presentValue(readEnv(env, "AI_SESSION_MAX_CALLS"));
  const rawInput = presentValue(readEnv(env, "AI_MAX_INPUT_TOKENS"));
  const sessionCalls = rawCalls === undefined ? defaults.sessionCalls : positiveInteger(rawCalls, MAX_AI_SESSION_CALLS);
  if (sessionCalls === undefined) return err("AI_SESSION_MAX_CALLS_INVALID");
  const maxInputTokens = rawInput === undefined ? defaults.maxInputTokens : positiveInteger(rawInput, MAX_AI_INPUT_TOKENS);
  if (maxInputTokens === undefined) return err("AI_MAX_INPUT_TOKENS_INVALID");
  return ok(Object.freeze({ sessionCalls, maxInputTokens }));
}

// ---------------------------------------------------------------- ports

/** Clock_Port backed by the system clock. */
export function createSystemClock(): ClockPort {
  return Object.freeze({ nowUtc: (): string => new Date().toISOString() });
}

/** Minimal Web Crypto surface used by the ID generator (injectable for tests). */
export interface RandomSource {
  getRandomValues(array: Uint8Array): Uint8Array;
  randomUUID(): string;
}

/**
 * ID_Generator_Port backed by Web Crypto. Session IDs: 32 random bytes as
 * base64url without padding (43 characters, DemoSessionIdSchema). Record IDs:
 * random UUIDs (identifier grammar of RecordIdSchema, ImportIdSchema, RunIdSchema).
 */
export function createCryptoIdGenerator(random: RandomSource = globalThis.crypto): IdGeneratorPort {
  return Object.freeze({
    sessionId(): string {
      const bytes = new Uint8Array(SESSION_ID_BYTES);
      random.getRandomValues(bytes);
      return Buffer.from(bytes).toString("base64url");
    },
    recordId(): string {
      return random.randomUUID();
    },
  });
}

/** Provider timer backed by the runtime timers. */
const SYSTEM_TIMER: AiTimerPort = Object.freeze({
  setTimeout(callback: () => void, ms: number): unknown {
    return setTimeout(callback, ms);
  },
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as Parameters<typeof clearTimeout>[0]);
  },
});

// ---------------------------------------------------------------- AI_Mode selection

interface AiSelection {
  readonly aiMode: AiMode;
  readonly explainer: AiExplainer | null;
}

interface AiWiring {
  readonly env: AppEnv;
  readonly clock: ClockPort;
  readonly timer: AiTimerPort;
  readonly adapter: InMemoryAdapter;
  readonly logger: AppLogger;
}

/** AI_TIMEOUT_MS / AI_MAX_OUTPUT_TOKENS for the simulated mode; invalid values fall back to defaults with a logged code. */
function readSimulatedLimits(wiring: AiWiring): { readonly timeoutMs: number; readonly maxOutputTokens: number } {
  const rawTimeout = presentValue(readEnv(wiring.env, "AI_TIMEOUT_MS"));
  const rawTokens = presentValue(readEnv(wiring.env, "AI_MAX_OUTPUT_TOKENS"));
  let timeoutMs = rawTimeout === undefined ? DEFAULT_AI_TIMEOUT_MS : positiveInteger(rawTimeout, MAX_AI_TIMEOUT_MS);
  let maxOutputTokens = rawTokens === undefined ? DEFAULT_MAX_OUTPUT_TOKENS : positiveInteger(rawTokens, MAX_LLM_OUTPUT_TOKENS);
  if (timeoutMs === undefined) {
    wiring.logger.log({ level: "warn", action: "configure_ai", code: "AI_TIMEOUT_MS_INVALID" });
    timeoutMs = DEFAULT_AI_TIMEOUT_MS;
  }
  if (maxOutputTokens === undefined) {
    wiring.logger.log({ level: "warn", action: "configure_ai", code: "AI_MAX_OUTPUT_TOKENS_INVALID" });
    maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS;
  }
  return { timeoutMs, maxOutputTokens };
}

/** Simulated mode keeps the earlier limits (20 calls, no input cap beyond the Port) unless the variables are set. */
const SIMULATED_BUDGET_DEFAULTS: AiBudget = Object.freeze({ sessionCalls: DEFAULT_SESSION_PROVIDER_CALLS, maxInputTokens: MAX_AI_INPUT_TOKENS });

function simulatedExplainer(wiring: AiWiring): Result<AiExplainer, "AI_EXPLAINER_CONFIG_INVALID"> {
  const { timeoutMs, maxOutputTokens } = readSimulatedLimits(wiring);
  const read = readAiBudget(wiring.env, SIMULATED_BUDGET_DEFAULTS);
  if (!read.ok) wiring.logger.log({ level: "warn", action: "configure_ai", code: read.error });
  const budget = read.ok ? read.value : SIMULATED_BUDGET_DEFAULTS;
  return createAiExplainer({
    provider: createMockLlmProvider(),
    source: "Simulated_AI",
    clock: wiring.clock,
    timer: wiring.timer,
    cache: wiring.adapter.explanations,
    quota: wiring.adapter.explanations,
    timeoutMs,
    maxOutputTokens,
    sessionQuota: budget.sessionCalls,
    maxInputTokens: budget.maxInputTokens,
  });
}

/** The real-mode explainer, or the reason it cannot be configured. */
function realExplainer(wiring: AiWiring): Result<AiExplainer, RealProviderReasonCode> {
  const { env } = wiring;
  if (presentValue(readEnv(env, "AI_REAL_PROVIDER_ENABLED")) !== "true") return err("AI_REAL_PROVIDER_DISABLED");
  const limits = readGlobalAiLimits(env);
  if (!limits.ok) return err(limits.error);
  const budget = readAiBudget(env, { sessionCalls: DEFAULT_REAL_SESSION_CALLS, maxInputTokens: DEFAULT_REAL_MAX_INPUT_TOKENS });
  if (!budget.ok) return err(budget.error);
  const config = readOpenAiCompatibleConfig(pickEnv(env, OPENAI_COMPATIBLE_ENV_KEYS));
  if (!config.ok) return err(config.error);
  const limiter = createGlobalAiLimiter(limits.value, wiring.clock);
  if (!limiter.ok) return err("AI_GLOBAL_LIMITS_INVALID");
  let provider: LlmProvider;
  try {
    provider = createOpenAiCompatibleProvider({
      baseUrl: config.value.baseUrl,
      model: config.value.model,
      apiKey: config.value.apiKey,
      timeoutMs: config.value.timeoutMs,
      maxOutputTokens: config.value.maxOutputTokens,
      reasoningEffort: config.value.reasoningEffort,
      responseFormat: config.value.responseFormat,
      // A closed reason (HTTP status class or fixed word), never provider text: safe for the allowlisting logger.
      onFailure: (reason) => {
        wiring.logger.log({ level: "warn", action: "call_provider", code: "PROVIDER_CALL_FAILED", outcomeCode: reason });
      },
    });
  } catch {
    // The adapter throws only its own configuration codes; report generically, without the message.
    return err("AI_REAL_PROVIDER_NOT_CONFIGURED");
  }
  // The explainer gets the same AI_TIMEOUT_MS: its timer fires before the adapter's backup deadline.
  const explainer = createAiExplainer({
    provider,
    source: "AI",
    clock: wiring.clock,
    timer: wiring.timer,
    cache: wiring.adapter.explanations,
    quota: wiring.adapter.explanations,
    globalLimiter: limiter.value,
    timeoutMs: config.value.timeoutMs,
    maxOutputTokens: config.value.maxOutputTokens,
    sessionQuota: budget.value.sessionCalls,
    maxInputTokens: budget.value.maxInputTokens,
    // A closed category (field or status name, never a value or response text): safe for the allowlisting logger.
    onRejection: (detail) => {
      wiring.logger.log({ level: "warn", action: "validate_explanation", code: "AI_RESPONSE_REJECTED", outcomeCode: detail });
    },
  });
  return explainer.ok ? ok(explainer.value) : err(explainer.error);
}

function selectAi(wiring: AiWiring): AiSelection {
  const { logger } = wiring;
  const requested = parseAiMode(readEnv(wiring.env, "AI_MODE"));
  if (requested.invalid) logger.log({ level: "warn", action: "configure_ai", code: "AI_MODE_INVALID" });

  let selection: AiSelection = { aiMode: "deterministic", explainer: null };
  if (requested.mode === "simulated") {
    const explainer = simulatedExplainer(wiring);
    if (explainer.ok) {
      selection = { aiMode: "simulated", explainer: explainer.value };
    } else {
      logger.log({ level: "error", action: "configure_ai", code: explainer.error });
    }
  } else if (requested.mode === "real") {
    const explainer = realExplainer(wiring);
    if (explainer.ok) {
      selection = { aiMode: "real", explainer: explainer.value };
    } else {
      logger.log({ level: "warn", action: "configure_ai", code: "AI_REAL_PROVIDER_NOT_CONFIGURED", outcomeCode: explainer.error });
    }
  }
  logger.log({ level: "info", action: "configure_ai", code: "AI_MODE_SELECTED", outcomeCode: selection.aiMode.toUpperCase() });
  return selection;
}

// ---------------------------------------------------------------- container

export interface AppContainerOptions {
  /** Environment to read (only ALLOWED_ENV_KEYS are read). */
  readonly env: AppEnv;
  readonly clock?: ClockPort;
  readonly ids?: IdGeneratorPort;
  readonly logger?: AppLogger;
  /** Overrides of the default Capacity_Limits (tests only; no environment variable sets them). */
  readonly capacityLimits?: Partial<CapacityLimits>;
  /** Provider timer (tests); defaults to the runtime timers. */
  readonly timer?: AiTimerPort;
}

export interface SessionSweeperOptions {
  readonly intervalMs?: number;
}

function buildUseCases(ports: {
  readonly adapter: InMemoryAdapter;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly currencyTable: CurrencyTable;
  readonly locks: KeyedMutex;
  readonly explainer: AiExplainer | null;
  readonly syntheticDataPolicy: NonNullable<Parameters<typeof requestExplanation>[0]["syntheticDataPolicy"]>;
  readonly sessionPolicy: SessionPolicy;
}) {
  const { adapter, clock, ids, currencyTable, locks, explainer, syntheticDataPolicy, sessionPolicy } = ports;
  const ttl = { ttlMs: sessionPolicy.ttlMs };
  const session = { sessions: adapter.sessions, clock, ids };
  const imports = { imports: adapter.imports, audit: adapter.audit, clock, ids, currencyTable };
  const runs = { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids, currencyTable };
  const queries = { runs: adapter.runs, decisions: adapter.decisions };
  const decisions = { runs: adapter.runs, decisions: adapter.decisions, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids, locks };
  const exporting = { runs: adapter.runs, decisions: adapter.decisions, audit: adapter.audit, clock, ids };
  const explanations = { runs: adapter.runs, audit: adapter.audit, clock, ids, explainer, syntheticDataPolicy };

  return Object.freeze({
    createSession: () => createSession(session),
    touchSession: (sessionId: string) => touchSession(session, sessionId, ttl),
    deleteSessionData: (sessionId: string) => deleteSessionData(session, sessionId),
    sweepExpiredSessions: () => sweepExpiredSessions(session, ttl),
    reclaimIdleSession: () => reclaimIdleSession(session, { idleMs: sessionPolicy.activeGraceMs }),
    importMovements: (input: Parameters<typeof importMovements>[1]) => importMovements(imports, input),
    createRun: (input: Parameters<typeof createRun>[1]) => createRun(runs, input),
    getImport: (input: Parameters<typeof getImport>[1]) => getImport({ imports: adapter.imports }, input),
    getRun: (input: Parameters<typeof getRun>[1]) => getRun(queries, input),
    listRuns: (input: Parameters<typeof listRuns>[1]) => listRuns(queries, input),
    getDashboard: (input: Parameters<typeof getDashboard>[1]) => getDashboard(queries, input),
    listMovements: (input: Parameters<typeof listMovements>[1]) => listMovements(queries, input),
    listPendingMovements: (input: Parameters<typeof listPendingMovements>[1]) => listPendingMovements(queries, input),
    getMatchDetail: (input: Parameters<typeof getMatchDetail>[1]) => getMatchDetail(queries, input),
    listMatches: (input: Parameters<typeof listMatches>[1]) => listMatches(queries, input),
    listAnomalies: (input: Parameters<typeof listAnomalies>[1]) => listAnomalies(queries, input),
    approveMatch: (input: Parameters<typeof approveMatch>[1]) => approveMatch(decisions, input),
    rejectMatch: (input: Parameters<typeof rejectMatch>[1]) => rejectMatch(decisions, input),
    reverseMatch: (input: Parameters<typeof reverseMatch>[1]) => reverseMatch(decisions, input),
    exportRun: (input: Parameters<typeof exportRun>[1]) => exportRun(exporting, input),
    requestExplanation: (input: Parameters<typeof requestExplanation>[1]) => requestExplanation(explanations, input),
  });
}

/** Use cases with every Port applied; route handlers pass request inputs only. */
export type AppUseCases = ReturnType<typeof buildUseCases>;

export interface AppContainer {
  /** Effective AI_Mode after validation (drives the "Simulated AI" banner). */
  readonly aiMode: AiMode;
  /** True when NODE_ENV is `production` (no development tooling, e.g. no 'unsafe-eval' in the CSP). */
  readonly production: boolean;
  /**
   * True in production unless FISCALBRIDGE_INSECURE_COOKIES is exactly `true`:
   * the session cookie gets `Secure` (Requirement 14.1).
   */
  readonly secureCookies: boolean;
  /** Session_TTL, activity protection window and trusted proxy hops (Requirements 14.5, 14.10, 14.11). */
  readonly sessionPolicy: SessionPolicy;
  readonly currencyTable: CurrencyTable;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly logger: AppLogger;
  readonly persistence: InMemoryAdapter;
  readonly locks: KeyedMutex;
  /** `null` in AI_Mode `deterministic`. */
  readonly explainer: AiExplainer | null;
  readonly useCases: AppUseCases;
  /** One Session_TTL sweep (up to 10 passes of 100 sessions); failures are logged, never thrown. */
  sweepOnce(): Promise<void>;
  /**
   * Capacity recovery at Max_Active_Sessions (Requirement 14.10): one Session_TTL
   * sweep pass, then, if it erased nothing, reclaims the least recently active
   * session idle past the protection window. Failures are logged, never thrown.
   */
  recoverCapacity(): Promise<void>;
  /** Starts the periodic Session_TTL sweeper once (unref'd timer). Returns a stop function. */
  startSessionSweeper(options?: SessionSweeperOptions): () => void;
}

/** Builds a container from explicit inputs. No global state; safe to call in tests. */
export function createAppContainer(options: AppContainerOptions): AppContainer {
  const { env } = options;
  const clock = options.clock ?? createSystemClock();
  const ids = options.ids ?? createCryptoIdGenerator();
  const logger = options.logger ?? createLogger({ now: () => clock.nowUtc() });
  const timer = options.timer ?? SYSTEM_TIMER;
  const currencyTable = DEFAULT_CURRENCY_TABLE;
  const persistence = createInMemoryAdapter(options.capacityLimits === undefined ? {} : { limits: options.capacityLimits });
  const locks = new KeyedMutex();
  const production = presentValue(readEnv(env, "NODE_ENV")) === "production";
  const insecureCookies = presentValue(readEnv(env, "FISCALBRIDGE_INSECURE_COOKIES")) === "true";
  const secureCookies = production && !insecureCookies;
  if (production && insecureCookies) logger.log({ level: "warn", action: "configure_http", code: "INSECURE_COOKIES_ENABLED" });

  const sessionRead = readSessionPolicy(pickEnv(env, SESSION_POLICY_ENV_KEYS));
  for (const code of sessionRead.invalid) logger.log({ level: "warn", action: "configure_http", code });
  const sessionPolicy = sessionRead.policy;

  const { aiMode, explainer } = selectAi({ env, clock, timer, adapter: persistence, logger });
  const syntheticDataPolicy = createSyntheticDataPolicy();
  const useCases = buildUseCases({ adapter: persistence, clock, ids, currencyTable, locks, explainer, syntheticDataPolicy, sessionPolicy });

  let sweeping = false;
  async function sweepOnce(): Promise<void> {
    if (sweeping) return;
    sweeping = true;
    try {
      for (let pass = 0; pass < MAX_SWEEP_PASSES_PER_TICK; pass += 1) {
        const report = await useCases.sweepExpiredSessions();
        if (!report.hasMore) break;
      }
    } catch {
      logger.log({ level: "error", action: "sweep_sessions", code: "SESSION_SWEEP_FAILED" });
    } finally {
      sweeping = false;
    }
  }

  async function recoverCapacity(): Promise<void> {
    try {
      const swept = await useCases.sweepExpiredSessions();
      if (swept.expiredCount > 0) return;
      const reclaimed = await useCases.reclaimIdleSession();
      if (reclaimed.reclaimed) logger.log({ level: "info", action: "create_session", code: "SESSION_CAPACITY_RECLAIMED" });
    } catch {
      logger.log({ level: "error", action: "create_session", code: "SESSION_RECLAIM_FAILED" });
    }
  }

  let stopSweeper: (() => void) | undefined;
  function startSessionSweeper(sweeperOptions: SessionSweeperOptions = {}): () => void {
    if (stopSweeper !== undefined) return stopSweeper;
    const intervalMs = sweeperOptions.intervalMs ?? SESSION_SWEEP_INTERVAL_MS;
    const handle: unknown = setInterval(() => {
      void sweepOnce();
    }, intervalMs);
    (handle as { unref?: () => void }).unref?.();
    const stop = (): void => {
      clearInterval(handle as Parameters<typeof clearInterval>[0]);
      stopSweeper = undefined;
    };
    stopSweeper = stop;
    return stop;
  }

  return Object.freeze({
    aiMode,
    production,
    secureCookies,
    sessionPolicy,
    currencyTable,
    clock,
    ids,
    logger,
    persistence,
    locks,
    explainer,
    useCases,
    sweepOnce,
    recoverCapacity,
    startSessionSweeper,
  });
}

// ---------------------------------------------------------------- process singleton

/** `globalThis` key of the process container (tests install their own container under it). */
export const CONTAINER_KEY = Symbol.for("fiscalbridge.web.appContainer");

type ContainerHolder = { [CONTAINER_KEY]?: AppContainer };

/**
 * The process-wide container, created on first use from `process.env` with the
 * Session_TTL sweeper started. Stored on `globalThis` so Next.js dev hot
 * reloads keep one In_Memory_Adapter, one mutex table and one AI limiter.
 */
export function getAppContainer(): AppContainer {
  const holder = globalThis as unknown as ContainerHolder;
  let container = holder[CONTAINER_KEY];
  if (container === undefined) {
    container = createAppContainer({ env: process.env });
    container.startSessionSweeper();
    holder[CONTAINER_KEY] = container;
  }
  return container;
}
