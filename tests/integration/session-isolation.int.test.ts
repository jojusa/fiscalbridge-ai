// Session isolation integration test (Requirements 14.8, 14.2, 14.3).
//
// Two Demo_Sessions run the full demo concurrently over one real
// In_Memory_Adapter, one Clock_Port, one ID_Generator_Port and one simulated
// AI_Explainer (Mock_LLM_Provider), exactly as one Web_App process would wire
// them: import the bank and ledger demo CSVs with the default profiles, create
// a run, approve one Pending_Review Match and request one Explanation.
//
// Then session B probes every read and write use case with session A's IDs
// (imports, run, Match, Anomaly, Idempotency_Keys). Each probe must give the
// same result as the same call with an ID that never existed (no existence
// leak, Requirement 14.3), append B audit records that differ only in the
// echoed entity IDs, and leave A's stored data deep-equal to its snapshot.
//
// Also checked: the same file content imported in both sessions gives two
// independent imports; Idempotency_Keys reused across sessions do not
// conflict; the Explanation cache and LLM call counter are per session; every
// Audit_Log record and Manual_Decision carries only its own session's actor
// hash; deleting session A leaves session B intact and fully queryable.
//
// Workspace packages resolve through their `exports` (built `dist`); build
// first (`npm run build` or `tsc -b`, as in `npm run verify`).
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createAiExplainer,
  createMockLlmProvider,
  MOCK_MODEL_ID,
  MOCK_PROVIDER_ID,
  PROMPT_VERSION,
  type AiTimerPort,
  type MockLlmProvider,
} from "@fiscalbridge/anomaly-analysis";
import {
  evidenceHash,
  type Anomaly,
  type AuditRecord,
  type ExplanationCacheKey,
  type MovementSource,
} from "@fiscalbridge/financial-contracts";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import {
  approveMatch,
  createRun,
  createSession,
  deleteSessionData,
  exportRun,
  getDashboard,
  getMatchDetail,
  importMovements,
  listAnomalies,
  listMatches,
  listMovements,
  listPendingMovements,
  listRuns,
  rejectMatch,
  requestExplanation,
  reverseMatch,
  sessionActorHash,
  testing,
  type DecideMatchInput,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";

const REPO_ROOT = new URL("../../", import.meta.url);
const NOW = "2026-12-01T08:00:00.000Z";
const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
const REASON = "Amount difference checked against the bank statement";

/** Idempotency_Keys used by BOTH sessions: keys are scoped per session, so they never conflict. */
const RUN_KEY = "00000000-0000-4000-8000-000000000001";
const DECISION_KEY = "00000000-0000-4000-8000-000000000002";

/** Valid-shaped IDs that no generator ever produced (the "non-existent resource" baseline). */
const UNKNOWN_IMPORT_ID = "never-record-000000000001";
const UNKNOWN_IMPORT_ID_2 = "never-record-000000000002";
const UNKNOWN_RUN_ID = "never-record-000000000003";

/** Timer that never fires: the Mock_LLM_Provider answers immediately. */
const NEVER: AiTimerPort = { setTimeout: () => undefined, clearTimeout: () => undefined };

let keyCounter = 100;
/** A fresh, valid Idempotency_Key (UUID) per call. */
function freshKey(): string {
  keyCounter += 1;
  return `00000000-0000-4000-8000-${String(keyCounter).padStart(12, "0")}`;
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`${label} is missing`);
  return value;
}

// ---------------------------------------------------------------- wiring (one process)

const adapter = createInMemoryAdapter();
const clock = new testing.FixedClock(NOW);
const ids = new testing.SequentialIdGenerator("iso");
const provider: MockLlmProvider = createMockLlmProvider();
const explainerResult = createAiExplainer({
  provider,
  source: "Simulated_AI",
  clock,
  timer: NEVER,
  cache: adapter.explanations,
  quota: adapter.explanations,
});
if (!explainerResult.ok) throw new Error(`createAiExplainer failed: ${explainerResult.error}`);
const explainer = explainerResult.value;

const sessionDeps = { sessions: adapter.sessions, clock, ids };
const importDeps = { imports: adapter.imports, audit: adapter.audit, clock, ids };
const runDeps = { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids };
const decideDeps = {
  runs: adapter.runs,
  decisions: adapter.decisions,
  idempotency: adapter.idempotency,
  audit: adapter.audit,
  clock,
  ids,
};
const queryDeps = { runs: adapter.runs, decisions: adapter.decisions };
const exportDeps = { runs: adapter.runs, decisions: adapter.decisions, audit: adapter.audit, clock, ids };
const explainDeps = { runs: adapter.runs, audit: adapter.audit, clock, ids, explainer };

// ---------------------------------------------------------------- demo flow

const FILES: Readonly<Record<MovementSource, Uint8Array>> = {
  bank: readFileSync(new URL("fixtures/demo/bank.csv", REPO_ROOT)),
  ledger: readFileSync(new URL("fixtures/demo/ledger.csv", REPO_ROOT)),
};

function defaultProfile(source: MovementSource): unknown {
  const parsed = readCsv(FILES[source], ",");
  if (!parsed.ok) throw new Error(`${source}: readCsv failed with ${parsed.error}`);
  return proposeProfileAndMapping(parsed.value.header.fields, source).profile;
}

interface DemoIds {
  readonly sessionId: string;
  readonly bankImportId: string;
  readonly ledgerImportId: string;
  readonly importsCreated: readonly boolean[];
  readonly runId: string;
  readonly runCreated: boolean;
  /** The Pending_Review R4 Match approved in the flow. */
  readonly approvedMatchId: string;
  /** A Pending_Review Match left untouched (reject probe target). */
  readonly pendingMatchId: string;
  /** The Amount_Difference Anomaly explained in the flow. */
  readonly anomalyId: string;
  /** A second Amount_Difference Anomaly, explained later for the cache isolation check. */
  readonly secondAnomalyId: string;
}

async function importOne(sessionId: string, source: MovementSource) {
  const imported = await importMovements(importDeps, {
    sessionId,
    source,
    bytes: FILES[source],
    profile: defaultProfile(source),
    accountScopeId: ACCOUNT_SCOPE_ID,
  });
  if (!imported.ok) throw new Error(`${source} import failed: ${imported.error}`);
  return imported.value;
}

/** Import both files, create a run, approve one Pending_Review Match, request one Explanation. */
async function runDemo(sessionId: string): Promise<DemoIds> {
  const [bank, ledger] = await Promise.all([importOne(sessionId, "bank"), importOne(sessionId, "ledger")]);
  const created = await createRun(runDeps, {
    sessionId,
    bankImportId: bank.importId,
    ledgerImportId: ledger.importId,
    idempotencyKey: RUN_KEY,
  });
  if (!created.ok) throw new Error(`createRun failed: ${created.error}`);
  const runId = created.value.run.runId;

  const r4 = await listMatches(queryDeps, {
    sessionId,
    runId,
    query: { statuses: ["Pending_Review"], ruleIds: ["R4_AMOUNT_DIFFERENCE"] },
  });
  if (!r4.ok) throw new Error(`listMatches failed: ${r4.error}`);
  const approvedMatchId = must(r4.value.page.rows[0], "R4 Pending_Review Match").matchId;
  const approved = await approveMatch(decideDeps, {
    sessionId,
    runId,
    matchId: approvedMatchId,
    reason: REASON,
    expectedRunVersion: 0,
    idempotencyKey: DECISION_KEY,
  });
  if (!approved.ok) throw new Error(`approveMatch failed: ${approved.error}`);
  expect(approved.value.replayed).toBe(false);

  const pending = await listMatches(queryDeps, { sessionId, runId, query: { statuses: ["Pending_Review"] } });
  if (!pending.ok) throw new Error(`listMatches failed: ${pending.error}`);
  const pendingMatchId = must(pending.value.page.rows[0], "remaining Pending_Review Match").matchId;

  const anomalies = await listAnomalies(queryDeps, { sessionId, runId, query: { types: ["Amount_Difference"] } });
  if (!anomalies.ok) throw new Error(`listAnomalies failed: ${anomalies.error}`);
  const [first, second] = anomalies.value.page.rows;
  const anomalyId = must(first, "first Amount_Difference Anomaly").anomalyId;
  const secondAnomalyId = must(second, "second Amount_Difference Anomaly").anomalyId;
  const explained = await requestExplanation(explainDeps, { sessionId, runId, anomalyId });
  if (!explained.ok) throw new Error(`requestExplanation failed: ${explained.error}`);
  expect(explained.value.source).toBe("Simulated_AI");
  expect(explained.value.fallbackReason).toBeUndefined();

  return {
    sessionId,
    bankImportId: bank.importId,
    ledgerImportId: ledger.importId,
    importsCreated: [bank.created, ledger.created],
    runId,
    runCreated: created.value.created,
    approvedMatchId,
    pendingMatchId,
    anomalyId,
    secondAnomalyId,
  };
}

// ---------------------------------------------------------------- snapshots and helpers

async function anomalyOf(sessionId: string, runId: string, anomalyId: string): Promise<Anomaly> {
  const run = must(await adapter.runs.get(sessionId, runId), `run ${runId}`);
  return must(
    run.result.anomalies.find((anomaly) => anomaly.anomalyId === anomalyId),
    `anomaly ${anomalyId}`,
  );
}

async function cacheKeyOf(sessionId: string, runId: string, anomalyId: string): Promise<ExplanationCacheKey> {
  const hash = evidenceHash((await anomalyOf(sessionId, runId, anomalyId)).evidence);
  if (!hash.ok) throw new Error(`evidenceHash failed: ${hash.error}`);
  return { evidenceHash: hash.value, provider: MOCK_PROVIDER_ID, model: MOCK_MODEL_ID, promptVersion: PROMPT_VERSION };
}

/** Every stored record of a session, read straight from the adapter (no audit writes). */
async function snapshot(demo: DemoIds, options: { readonly withAudit: boolean }) {
  const { sessionId, runId } = demo;
  const explanationKeys = await Promise.all([
    cacheKeyOf(sessionId, runId, demo.anomalyId),
    cacheKeyOf(sessionId, runId, demo.secondAnomalyId),
  ]);
  return {
    session: await adapter.sessions.get(sessionId),
    imports: await Promise.all([adapter.imports.get(sessionId, demo.bankImportId), adapter.imports.get(sessionId, demo.ledgerImportId)]),
    importCount: await adapter.imports.count(sessionId),
    runs: await adapter.runs.list(sessionId),
    decisions: await adapter.decisions.list(sessionId, runId),
    idempotency: await Promise.all([
      adapter.idempotency.get(sessionId, { operation: "create_run" }, RUN_KEY),
      adapter.idempotency.get(sessionId, { operation: "manual_decision", runId }, DECISION_KEY),
    ]),
    explanations: await Promise.all(explanationKeys.map((key) => adapter.explanations.get(sessionId, key))),
    ...(options.withAudit ? { audit: await adapter.audit.list(sessionId) } : {}),
  };
}

/** An audit record without the fields that legitimately differ between two probes. */
function auditShape(record: AuditRecord) {
  return { action: record.action, actor: record.actor, runVersion: record.runVersion, outcomeCode: record.outcomeCode };
}

/**
 * Runs `foreign` (B with A's IDs) and `unknown` (B with never-existing IDs) and
 * asserts identical results and identical B audit records apart from record ID,
 * timestamp and the echoed entity IDs.
 */
async function expectSameAsUnknown<R>(
  label: string,
  sessionId: string,
  foreign: () => Promise<R>,
  unknown: () => Promise<R>,
): Promise<R> {
  const auditBefore = (await adapter.audit.list(sessionId)).length;
  const foreignResult = await foreign();
  const auditMiddle = await adapter.audit.list(sessionId);
  const unknownResult = await unknown();
  const auditAfter = await adapter.audit.list(sessionId);
  expect(foreignResult, `${label}: foreign ID result equals unknown ID result`).toEqual(unknownResult);
  const foreignAudit = auditMiddle.slice(auditBefore).map(auditShape);
  const unknownAudit = auditAfter.slice(auditMiddle.length).map(auditShape);
  expect(foreignAudit, `${label}: audit records equal apart from entity IDs`).toEqual(unknownAudit);
  return foreignResult;
}

// ---------------------------------------------------------------- the test

describe("Session isolation between concurrent Demo_Sessions (Requirements 14.8, 14.2, 14.3)", () => {
  let a: DemoIds;
  let b: DemoIds;

  beforeAll(async () => {
    const sessions = await Promise.all([createSession(sessionDeps), createSession(sessionDeps)]);
    const [sessionA, sessionB] = sessions.map((created) => {
      if (!created.ok) throw new Error(`createSession failed: ${created.error}`);
      return created.value.sessionId;
    });
    // Both sessions run the whole demo at the same time.
    [a, b] = await Promise.all([runDemo(must(sessionA, "session A")), runDemo(must(sessionB, "session B"))]);
  });

  it("runs the demo independently: same files and keys give separate imports, runs and decisions", async () => {
    expect(a.sessionId).not.toBe(b.sessionId);
    // Same file content in both sessions: each import is created, none is deduplicated across sessions.
    expect(a.importsCreated).toEqual([true, true]);
    expect(b.importsCreated).toEqual([true, true]);
    expect(new Set([a.bankImportId, a.ledgerImportId, b.bankImportId, b.ledgerImportId]).size).toBe(4);
    // The same create_run Idempotency_Key in both sessions creates two runs.
    expect(a.runCreated).toBe(true);
    expect(b.runCreated).toBe(true);
    expect(a.runId).not.toBe(b.runId);
    // Match and Anomaly IDs derive from content, so equal data yields equal IDs;
    // isolation therefore rests on the session and Run ID scoping probed below.
    expect(a.approvedMatchId).toBe(b.approvedMatchId);
    expect(a.anomalyId).toBe(b.anomalyId);

    for (const demo of [a, b]) {
      const runs = await listRuns(queryDeps, { sessionId: demo.sessionId });
      if (!runs.ok) throw new Error(runs.error);
      expect(runs.value.runs.map((run) => run.runId)).toEqual([demo.runId]);
      expect(runs.value.latestRunId).toBe(demo.runId);
      expect(runs.value.runs[0]?.runVersion).toBe(1);
      // The same manual_decision Idempotency_Key in both sessions records one decision each.
      const decisions = await adapter.decisions.list(demo.sessionId, demo.runId);
      expect(decisions.map((d) => [d.kind, d.matchId, d.idempotencyKey, d.actor])).toEqual([
        ["approve", demo.approvedMatchId, DECISION_KEY, sessionActorHash(demo.sessionId)],
      ]);
      const createRecord = await adapter.idempotency.get(demo.sessionId, { operation: "create_run" }, RUN_KEY);
      expect(createRecord?.outcome.runId).toBe(demo.runId);
    }
    // Neither session's stored data names the other session's imports or run.
    const storedB = JSON.stringify(await snapshot(b, { withAudit: true }), (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    for (const foreignId of [a.sessionId, a.bankImportId, a.ledgerImportId, a.runId]) expect(storedB).not.toContain(foreignId);
    // Each session made its own provider call for the same anomaly (no shared cache entry).
    expect(provider.callCount).toBe(2);
  });

  it("answers every cross-session access exactly like a non-existent ID and leaves A unchanged", async () => {
    const beforeA = await snapshot(a, { withAudit: true });
    const beforeB = await snapshot(b, { withAudit: false });
    const callsBefore = provider.callCount;
    const sid = b.sessionId;

    // createRun with A's imports (both, or mixed with one of B's own).
    const notFoundImport = await expectSameAsUnknown(
      "createRun with A's imports",
      sid,
      () => createRun(runDeps, { sessionId: sid, bankImportId: a.bankImportId, ledgerImportId: a.ledgerImportId, idempotencyKey: freshKey() }),
      () => createRun(runDeps, { sessionId: sid, bankImportId: UNKNOWN_IMPORT_ID, ledgerImportId: UNKNOWN_IMPORT_ID_2, idempotencyKey: freshKey() }),
    );
    expect(notFoundImport).toEqual({ ok: false, error: "IMPORT_NOT_FOUND" });
    await expectSameAsUnknown(
      "createRun with A's bank import and B's ledger import",
      sid,
      () => createRun(runDeps, { sessionId: sid, bankImportId: a.bankImportId, ledgerImportId: b.ledgerImportId, idempotencyKey: freshKey() }),
      () => createRun(runDeps, { sessionId: sid, bankImportId: UNKNOWN_IMPORT_ID, ledgerImportId: b.ledgerImportId, idempotencyKey: freshKey() }),
    );
    // createRun with the shared RUN_KEY and A's payload: B's own key, B's own conflict.
    const keyConflict = await expectSameAsUnknown(
      "createRun with RUN_KEY and A's imports",
      sid,
      () => createRun(runDeps, { sessionId: sid, bankImportId: a.bankImportId, ledgerImportId: a.ledgerImportId, idempotencyKey: RUN_KEY }),
      () => createRun(runDeps, { sessionId: sid, bankImportId: UNKNOWN_IMPORT_ID, ledgerImportId: UNKNOWN_IMPORT_ID_2, idempotencyKey: RUN_KEY }),
    );
    expect(keyConflict).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });

    // Read use cases with A's Run ID.
    const runNotFound = { ok: false, error: "RUN_NOT_FOUND" };
    const reads: readonly (readonly [string, (runId: string) => Promise<unknown>])[] = [
      ["getDashboard", (runId) => getDashboard(queryDeps, { sessionId: sid, runId })],
      ["listMovements", (runId) => listMovements(queryDeps, { sessionId: sid, runId })],
      ["listMatches", (runId) => listMatches(queryDeps, { sessionId: sid, runId })],
      ["listAnomalies", (runId) => listAnomalies(queryDeps, { sessionId: sid, runId })],
      ["listPendingMovements", (runId) => listPendingMovements(queryDeps, { sessionId: sid, runId })],
      ["getMatchDetail", (runId) => getMatchDetail(queryDeps, { sessionId: sid, runId, matchId: a.approvedMatchId })],
      ["exportRun csv", (runId) => exportRun(exportDeps, { sessionId: sid, runId, format: "csv" })],
      ["exportRun json", (runId) => exportRun(exportDeps, { sessionId: sid, runId, format: "json" })],
      ["requestExplanation", (runId) => requestExplanation(explainDeps, { sessionId: sid, runId, anomalyId: a.anomalyId })],
    ];
    for (const [label, call] of reads) {
      const result = await expectSameAsUnknown(label, sid, () => call(a.runId), () => call(UNKNOWN_RUN_ID));
      expect(result, label).toEqual(runNotFound);
    }

    // Decisions with A's Run ID and Match IDs: A's exact replayed payload (same
    // key, same body), a fresh key, and every decision kind.
    const decisionOf = (runId: string, overrides: Partial<DecideMatchInput>): DecideMatchInput => ({
      sessionId: sid,
      runId,
      matchId: a.approvedMatchId,
      reason: REASON,
      expectedRunVersion: 0,
      idempotencyKey: DECISION_KEY,
      ...overrides,
    });
    const decisions: readonly (readonly [string, (runId: string) => Promise<unknown>])[] = [
      ["approve replaying A's key and payload", (runId) => approveMatch(decideDeps, decisionOf(runId, {}))],
      [
        "approve with A's current Run_Version",
        (runId) => approveMatch(decideDeps, decisionOf(runId, { matchId: a.pendingMatchId, expectedRunVersion: 1, idempotencyKey: freshKey() })),
      ],
      [
        "reject",
        (runId) => rejectMatch(decideDeps, decisionOf(runId, { matchId: a.pendingMatchId, expectedRunVersion: 1, idempotencyKey: freshKey() })),
      ],
      ["reverse", (runId) => reverseMatch(decideDeps, decisionOf(runId, { expectedRunVersion: 1, idempotencyKey: freshKey() }))],
    ];
    for (const [label, call] of decisions) {
      const result = await expectSameAsUnknown(label, sid, () => call(a.runId), () => call(UNKNOWN_RUN_ID));
      expect(result, label).toEqual(runNotFound);
    }

    // A is untouched (including its Audit_Log); B's stored data is unchanged too.
    expect(await snapshot(a, { withAudit: true }), "session A after B's probes").toEqual(beforeA);
    expect(await snapshot(b, { withAudit: false }), "session B after its own failed probes").toEqual(beforeB);
    // No probe reached the LLM_Provider.
    expect(provider.callCount).toBe(callsBefore);
  });

  it("keeps the Explanation cache and LLM call counter per session", async () => {
    const keyA = await cacheKeyOf(a.sessionId, a.runId, a.secondAnomalyId);
    const keyB = await cacheKeyOf(b.sessionId, b.runId, b.secondAnomalyId);
    expect(keyA).toEqual(keyB); // equal Evidence, equal cache key: only the session scope separates them

    const start = provider.callCount;
    const first = await requestExplanation(explainDeps, { sessionId: a.sessionId, runId: a.runId, anomalyId: a.secondAnomalyId });
    if (!first.ok) throw new Error(first.error);
    expect(first.value.source).toBe("Simulated_AI");
    expect(first.value.fallbackReason).toBeUndefined();
    expect(provider.callCount).toBe(start + 1);
    expect(await adapter.explanations.get(a.sessionId, keyA)).toBeDefined();
    expect(await adapter.explanations.get(b.sessionId, keyB), "A's entry is not visible to B").toBeUndefined();

    // A again: cache hit, no provider call.
    const again = await requestExplanation(explainDeps, { sessionId: a.sessionId, runId: a.runId, anomalyId: a.secondAnomalyId });
    if (!again.ok) throw new Error(again.error);
    expect(again.value.explanation).toEqual(first.value.explanation);
    expect(provider.callCount).toBe(start + 1);

    // B for the same Evidence: its own provider call, not A's cached entry.
    const fromB = await requestExplanation(explainDeps, { sessionId: b.sessionId, runId: b.runId, anomalyId: b.secondAnomalyId });
    if (!fromB.ok) throw new Error(fromB.error);
    expect(fromB.value.source).toBe("Simulated_AI");
    expect(provider.callCount).toBe(start + 2);
    expect(await adapter.explanations.get(b.sessionId, keyB)).toBeDefined();
  });

  it("writes Audit_Log records and Manual_Decisions with each session's own actor hash only", async () => {
    for (const [own, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const records = await adapter.audit.list(own.sessionId);
      expect(records.length).toBeGreaterThan(0);
      const actors = new Set(records.map((record) => record.actor));
      expect([...actors]).toEqual([sessionActorHash(own.sessionId)]);
      // Successful operations name only own entities. (Failed probes echo the IDs
      // the caller sent, by design of Requirement 16.1, so they are excluded here;
      // `expectSameAsUnknown` already proved they reveal nothing.)
      for (const record of records.filter((r) => r.outcomeCode === "OK")) {
        for (const foreignId of [other.runId, other.bankImportId, other.ledgerImportId]) {
          expect(record.entityIds, `${record.action} names no ID of the other session`).not.toContain(foreignId);
        }
      }
      const decisions = await adapter.decisions.list(own.sessionId, own.runId);
      expect(new Set(decisions.map((decision) => decision.actor))).toEqual(new Set([sessionActorHash(own.sessionId)]));
    }
    // Every audited operation of the flow is present in each session.
    for (const demo of [a, b]) {
      const outcomes = (await adapter.audit.list(demo.sessionId)).map((record) => `${record.action}:${record.outcomeCode}`);
      for (const expected of ["import_movements:OK", "create_run:OK", "approve_match:OK", "request_explanation:OK"]) {
        expect(outcomes, `${demo.sessionId} audit`).toContain(expected);
      }
    }
  });

  it("deletes session A without affecting session B, which stays fully queryable", async () => {
    const beforeB = await snapshot(b, { withAudit: true });
    const callsBefore = provider.callCount;
    const deleted = await deleteSessionData(sessionDeps, a.sessionId);
    expect(deleted.ok).toBe(true);

    // A is gone: only the single deletion record remains.
    expect(await adapter.sessions.get(a.sessionId)).toBeUndefined();
    expect(await adapter.runs.list(a.sessionId)).toEqual([]);
    expect(await adapter.imports.get(a.sessionId, a.bankImportId)).toBeUndefined();
    expect(await adapter.decisions.list(a.sessionId, a.runId)).toEqual([]);
    expect(await adapter.idempotency.get(a.sessionId, { operation: "create_run" }, RUN_KEY)).toBeUndefined();
    expect(await adapter.explanations.get(a.sessionId, await cacheKeyOf(b.sessionId, b.runId, b.anomalyId))).toBeUndefined();
    const auditA = await adapter.audit.list(a.sessionId);
    expect(auditA.map((record) => [record.action, record.actor, record.entityIds])).toEqual([
      ["delete_session_data", sessionActorHash(a.sessionId), []],
    ]);

    // B is intact.
    expect(await snapshot(b, { withAudit: true }), "session B after deleting A").toEqual(beforeB);

    // And B can still use every query, export, decision and explanation.
    const ref = { sessionId: b.sessionId, runId: b.runId };
    const runs = await listRuns(queryDeps, { sessionId: b.sessionId });
    expect(runs.ok && runs.value.latestRunId).toBe(b.runId);
    const dashboard = await getDashboard(queryDeps, ref);
    expect(dashboard.ok && dashboard.value.run.runVersion).toBe(1);
    expect((await listMovements(queryDeps, ref)).ok).toBe(true);
    expect((await listMatches(queryDeps, ref)).ok).toBe(true);
    expect((await listAnomalies(queryDeps, ref)).ok).toBe(true);
    expect((await listPendingMovements(queryDeps, ref)).ok).toBe(true);
    const detail = await getMatchDetail(queryDeps, { ...ref, matchId: b.approvedMatchId });
    if (!detail.ok) throw new Error(detail.error);
    expect(detail.value.status).toBe("Manually_Reconciled");
    expect(detail.value.decisions.map((decision) => decision.kind)).toEqual(["approve"]);
    for (const format of ["csv", "json"] as const) {
      const exported = await exportRun(exportDeps, { ...ref, format });
      if (!exported.ok) throw new Error(exported.error);
      expect(exported.value.runVersion).toBe(1);
      for (const foreignId of [a.sessionId, a.runId, a.bankImportId, a.ledgerImportId]) {
        expect(exported.value.body, `${format} export names nothing of session A`).not.toContain(foreignId);
      }
    }
    const explained = await requestExplanation(explainDeps, { ...ref, anomalyId: b.anomalyId });
    if (!explained.ok) throw new Error(explained.error);
    expect(explained.value.source).toBe("Simulated_AI");
    expect(provider.callCount, "B's cached Explanation survived A's deletion").toBe(callsBefore);
    const reversed = await reverseMatch(decideDeps, {
      ...ref,
      matchId: b.approvedMatchId,
      reason: "Reversed after review",
      expectedRunVersion: 1,
      idempotencyKey: freshKey(),
    });
    if (!reversed.ok) throw new Error(reversed.error);
    expect(reversed.value.runVersion).toBe(2);

    // B's Audit_Log still starts with its own earlier records.
    const auditB = await adapter.audit.list(b.sessionId);
    expect(auditB.slice(0, beforeB.audit?.length ?? 0)).toEqual(beforeB.audit);
  });
});
