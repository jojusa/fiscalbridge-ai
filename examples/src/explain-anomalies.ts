// Explains the anomalies of the synthetic demo with the anomaly-analysis package, with no network
// and no real model, and shows the rule "AI explains, never decides":
//
//  1. Every anomaly gets a deterministic Explanation built only from the engine's Evidence.
//  2. The Simulated AI path (Mock_LLM_Provider, a local stub) runs through the AI_Explainer with
//     in-memory ports. A valid answer is accepted and labelled "Simulated_AI".
//  3. An answer that cites something outside the Evidence is discarded, and the Explanation falls
//     back to the deterministic one with a Fallback_Reason_Code.
//  4. The Reconciliation_Result is identical before and after all of this: an Explanation changes
//     no Match_Status, amount or movement.
import { readFileSync } from "node:fs";
import {
  DemoSessionIdSchema,
  err,
  ok,
  validate,
  type Anomaly,
  type DemoSessionId,
  type ExplanationCacheKey,
  type ExplanationRecord,
  type ReconciliationResult,
  type Result,
} from "@fiscalbridge/financial-contracts";
import {
  createAiExplainer,
  createMockLlmProvider,
  explainDeterministic,
  type AiTimerPort,
  type ExplanationCachePort,
  type MockLlmBehavior,
  type ProviderCallQuotaErrorCode,
  type ProviderCallQuotaPort,
} from "@fiscalbridge/anomaly-analysis";
import { DEFAULT_RULE_CONFIG, reconcile } from "@fiscalbridge/reconciliation-core";
import { defaultBankProfile, defaultLedgerProfile, importCsv } from "@fiscalbridge/reconciliation-importers";

const DEMO_DIRECTORY = new URL("../../fixtures/demo/", import.meta.url);
const ACCOUNT_SCOPE = "DEMO-ACC-001";
const FIXED_NOW = "2026-12-01T08:00:00.000Z";

function expectOk<T, E extends string>(result: Result<T, E>, label: string): T {
  if (!result.ok) throw new Error(`${label} failed: ${result.error}`);
  return result.value;
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** A stable text form of a result. The amounts are bigint, which JSON.stringify cannot write by itself. */
function snapshot(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) => (typeof field === "bigint" ? field.toString() : field));
}

/** Session-scoped Explanation cache held in a Map. The Application_Layer repository does the same. */
class MemoryExplanationCache implements ExplanationCachePort {
  readonly #records = new Map<string, ExplanationRecord>();

  get(sessionId: DemoSessionId, key: ExplanationCacheKey): Promise<ExplanationRecord | undefined> {
    return Promise.resolve(this.#records.get(`${sessionId}|${snapshot(key)}`));
  }

  put(sessionId: DemoSessionId, record: ExplanationRecord): Promise<Result<void, string>> {
    this.#records.set(`${sessionId}|${snapshot(record.key)}`, record);
    return Promise.resolve(ok(undefined));
  }
}

/** Counts provider calls per session and refuses more than the limit it is given. */
class MemoryCallQuota implements ProviderCallQuotaPort {
  readonly #used = new Map<string, number>();

  reserveProviderCall(sessionId: DemoSessionId, maxCallsPerSession: number): Promise<Result<{ readonly callsUsed: number }, ProviderCallQuotaErrorCode>> {
    const callsUsed = (this.#used.get(sessionId) ?? 0) + 1;
    if (callsUsed > maxCallsPerSession) return Promise.resolve(err("AI_QUOTA_EXCEEDED"));
    this.#used.set(sessionId, callsUsed);
    return Promise.resolve(ok({ callsUsed }));
  }
}

const timer: AiTimerPort = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

function explainerWith(behavior: MockLlmBehavior) {
  const provider = createMockLlmProvider({ behavior });
  const explainer = expectOk(
    createAiExplainer({
      provider,
      source: "Simulated_AI",
      clock: { nowUtc: () => FIXED_NOW },
      timer,
      cache: new MemoryExplanationCache(),
      quota: new MemoryCallQuota(),
    }),
    "createAiExplainer",
  );
  return { explainer, provider };
}

function readDemoFile(name: string): Uint8Array {
  return readFileSync(new URL(name, DEMO_DIRECTORY));
}

const bank = expectOk(
  importCsv(
    readDemoFile("bank.csv"),
    defaultBankProfile({ date: "Date", amount: "Amount", currency: "Currency", reference: "Reference", description: "Description", externalId: "Transaction ID" }),
    ACCOUNT_SCOPE,
  ),
  "bank import",
);
const ledger = expectOk(
  importCsv(
    readDemoFile("ledger.csv"),
    defaultLedgerProfile({
      date: "Posting Date",
      debit: "Debit",
      credit: "Credit",
      currency: "Currency",
      reference: "Document Number",
      description: "Concept",
      externalId: "ID",
    }),
    ACCOUNT_SCOPE,
  ),
  "ledger import",
);
const result: ReconciliationResult = expectOk(reconcile(bank.movements, ledger.movements, DEFAULT_RULE_CONFIG), "reconcile");
const before = snapshot(result);
const checkedSession = validate(DemoSessionIdSchema, "example-session-000000000001");
if (!checkedSession.ok) throw new Error("the example session ID is not valid");
const sessionId = checkedSession.value;

// 1. Deterministic Explanations: one per anomaly, from the Evidence only.
check(result.anomalies.length > 0, "the demo should produce anomalies");
const byType = new Map<string, number>();
for (const anomaly of result.anomalies) {
  const explanation = explainDeterministic(anomaly, result);
  check(explanation.source === "Deterministic", `${anomaly.anomalyId}: expected a deterministic Explanation`);
  check(explanation.anomalyType === anomaly.type, `${anomaly.anomalyId}: the Explanation names another anomaly type`);
  check(explanation.ruleId === anomaly.evidence.ruleId, `${anomaly.anomalyId}: the Explanation cites a rule outside the Evidence`);
  byType.set(anomaly.type, (byType.get(anomaly.type) ?? 0) + 1);
}
console.log(
  `deterministic: ${String(result.anomalies.length)} explanations (${[...byType.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, count]) => `${type}=${String(count)}`)
    .join(", ")})`,
);

// 2. Simulated AI, valid answer.
const sample: Anomaly | undefined = result.anomalies.find((anomaly) => anomaly.type === "Amount_Difference") ?? result.anomalies[0];
check(sample !== undefined, "the demo should produce an anomaly to explain");
const valid = explainerWith({ kind: "valid" });
const accepted = await valid.explainer.explainWithOutcome(sessionId, sample, result);
check(accepted.code === "AI_ACCEPTED", `a valid simulated answer should be accepted, got ${accepted.code}`);
check(accepted.explanation.source === "Simulated_AI", "an accepted simulated answer is labelled Simulated_AI");
const callsAfterFirst = valid.provider.callCount;
check(accepted.providerCalled && callsAfterFirst === 1, "the stub provider is called once");
// Asking again returns the cached Explanation: no second provider call.
const cached = await valid.explainer.explainWithOutcome(sessionId, sample, result);
check(cached.code === "CACHE_HIT" && !cached.providerCalled && valid.provider.callCount === callsAfterFirst, "the second request is served from the cache");
console.log(`simulated AI: ${accepted.code}, source ${accepted.explanation.source}, then ${cached.code}`);

// 3. A citation outside the Evidence is rejected and the deterministic Explanation takes over.
const invalid = explainerWith({ kind: "citation_outside_evidence" });
const fallback = await invalid.explainer.explainWithOutcome(sessionId, sample, result);
check(fallback.explanation.source === "Deterministic", "a rejected answer falls back to the deterministic Explanation");
check(fallback.explanation.fallbackReason !== undefined, "the fallback carries a Fallback_Reason_Code");
console.log(`rejected answer: fallback to ${fallback.explanation.source}, reason ${fallback.explanation.fallbackReason ?? "none"}`);

// 4. Nothing above changed the result.
check(snapshot(result) === before, "the Reconciliation_Result changed while explaining");
console.log("the Reconciliation_Result is unchanged: explanations never decide");
