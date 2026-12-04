// Audit_Log limits of live sessions through the use cases (Requirement 16.4; FB-FINAL-01).
//
// One real In_Memory_Adapter with a small per-session Audit_Log limit. A session runs the demo flow
// (two imports, one run, one decision) and then fills its Audit_Log. From then on every audited
// operation is rejected with SESSION_LIMIT_EXCEEDED *before* it changes any financial state: no new
// import, no new Run_Version, no new decision, no Explanation. Nothing already recorded is dropped,
// read-only queries still work, another session is not affected, and "Delete my data" still works.
//
// Workspace packages resolve through their `exports` (built `dist`); build first (`tsc -b`).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MovementSource } from "@fiscalbridge/financial-contracts";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import {
  approveMatch,
  createRun,
  createSession,
  deleteSessionData,
  exportRun,
  importMovements,
  listAnomalies,
  listMatches,
  requestExplanation,
  testing,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter, type InMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";

const REPO_ROOT = new URL("../../", import.meta.url);
const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
const OTHER_SCOPE_ID = "DEMO-ACC-002";
const REASON = "Amount difference checked against the bank statement";
const RUN_KEY = "00000000-0000-4000-8000-000000000001";
const FILES: Readonly<Record<MovementSource, Uint8Array>> = {
  bank: readFileSync(new URL("fixtures/demo/bank.csv", REPO_ROOT)),
  ledger: readFileSync(new URL("fixtures/demo/ledger.csv", REPO_ROOT)),
};

function defaultProfile(source: MovementSource): unknown {
  const parsed = readCsv(FILES[source], ",");
  if (!parsed.ok) throw new Error(`${source}: readCsv failed with ${parsed.error}`);
  return proposeProfileAndMapping(parsed.value.header.fields, source).profile;
}

function wire(adapter: InMemoryAdapter) {
  const clock = new testing.FixedClock("2026-12-01T08:00:00.000Z");
  const ids = new testing.SequentialIdGenerator("aud");
  return {
    sessionDeps: { sessions: adapter.sessions, clock, ids },
    importDeps: { imports: adapter.imports, audit: adapter.audit, clock, ids },
    runDeps: { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids },
    decideDeps: { runs: adapter.runs, decisions: adapter.decisions, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids },
    queryDeps: { runs: adapter.runs, decisions: adapter.decisions },
    exportDeps: { runs: adapter.runs, decisions: adapter.decisions, audit: adapter.audit, clock, ids },
    explainDeps: { runs: adapter.runs, audit: adapter.audit, clock, ids, explainer: null },
  };
}

type Wiring = ReturnType<typeof wire>;

async function newSession(w: Wiring): Promise<string> {
  const created = await createSession(w.sessionDeps);
  if (!created.ok) throw new Error(`createSession failed: ${created.error}`);
  return created.value.sessionId;
}

function importOne(w: Wiring, sessionId: string, source: MovementSource, accountScopeId = ACCOUNT_SCOPE_ID) {
  return importMovements(w.importDeps, { sessionId, source, bytes: FILES[source], profile: defaultProfile(source), accountScopeId });
}

/** Two imports, one run and one approved Match: 5 audit records. Returns the IDs the probes need. */
async function runDemo(w: Wiring, sessionId: string) {
  const bank = await importOne(w, sessionId, "bank");
  const ledger = await importOne(w, sessionId, "ledger");
  if (!bank.ok || !ledger.ok) throw new Error("demo import failed");
  const created = await createRun(w.runDeps, { sessionId, bankImportId: bank.value.importId, ledgerImportId: ledger.value.importId, idempotencyKey: RUN_KEY });
  if (!created.ok) throw new Error(`createRun failed: ${created.error}`);
  const runId = created.value.run.runId;
  const pending = await listMatches(w.queryDeps, { sessionId, runId, query: { statuses: ["Pending_Review"] } });
  if (!pending.ok || pending.value.page.rows.length < 2) throw new Error("the demo needs two Pending_Review Matches");
  const [first, second] = pending.value.page.rows;
  const approved = await approveMatch(w.decideDeps, {
    sessionId,
    runId,
    matchId: first?.matchId ?? "",
    reason: REASON,
    expectedRunVersion: 0,
    idempotencyKey: "00000000-0000-4000-8000-000000000002",
  });
  if (!approved.ok) throw new Error(`approveMatch failed: ${approved.error}`);
  const anomalies = await listAnomalies(w.queryDeps, { sessionId, runId, query: {} });
  if (!anomalies.ok || anomalies.value.page.rows[0] === undefined) throw new Error("the demo needs an Anomaly");
  return {
    runId,
    bankImportId: bank.value.importId,
    ledgerImportId: ledger.value.importId,
    secondMatchId: second?.matchId ?? "",
    anomalyId: anomalies.value.page.rows[0].anomalyId,
  };
}

/** Everything a rejected operation must leave as it was. */
async function stateOf(adapter: InMemoryAdapter, sessionId: string, runId: string) {
  return {
    imports: await adapter.imports.count(sessionId),
    runs: await adapter.runs.list(sessionId),
    decisions: await adapter.decisions.list(sessionId, runId),
    audit: await adapter.audit.list(sessionId),
  };
}

describe("Audit_Log limit of a live session (Requirement 16.4)", () => {
  it("rejects every audited operation before it changes state, once the session Audit_Log is full", async () => {
    // The demo flow records 5 records (an approval records its Match and the movements it reconciles); the 6th fills the session.
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 6 } });
    const w = wire(adapter);
    const sessionId = await newSession(w);
    const { runId, bankImportId, ledgerImportId, secondMatchId, anomalyId } = await runDemo(w, sessionId);
    expect((await adapter.audit.list(sessionId)).length).toBe(5);
    const filled = await exportRun(w.exportDeps, { sessionId, runId, format: "csv" });
    expect(filled.ok).toBe(true);
    expect((await adapter.audit.list(sessionId)).length).toBe(6);

    const before = await stateOf(adapter, sessionId, runId);
    const refused = adapter.usage().refusedAuditRecords;

    expect(await importOne(w, sessionId, "ledger", OTHER_SCOPE_ID)).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(
      await approveMatch(w.decideDeps, {
        sessionId,
        runId,
        matchId: secondMatchId,
        reason: REASON,
        expectedRunVersion: 1,
        idempotencyKey: "00000000-0000-4000-8000-000000000003",
      }),
    ).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(await exportRun(w.exportDeps, { sessionId, runId, format: "csv" })).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(await requestExplanation(w.explainDeps, { sessionId, runId, anomalyId })).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    const second = await createRun(w.runDeps, {
      sessionId,
      bankImportId,
      ledgerImportId,
      idempotencyKey: "00000000-0000-4000-8000-000000000004",
    });
    expect(second).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });

    // Nothing changed: same imports, same runs and Run_Version, same decisions, same Audit_Log (no drop, no eviction).
    expect(await stateOf(adapter, sessionId, runId)).toEqual(before);
    expect(before.runs.map((run) => run.runVersion)).toEqual([1]);
    expect(before.decisions).toHaveLength(1);
    // The rejections are counted, not silent: this exact set of refused records is visible in usage().
    expect(adapter.usage().refusedAuditRecords).toBeGreaterThan(refused);

    // Reads are not audited and still work.
    const pending = await listMatches(w.queryDeps, { sessionId, runId, query: { statuses: ["Pending_Review"] } });
    expect(pending.ok).toBe(true);

    // "Delete my data" always works and frees the session's records.
    expect((await deleteSessionData(w.sessionDeps, sessionId)).ok).toBe(true);
    expect((await adapter.audit.list(sessionId)).map((record) => record.action)).toEqual(["delete_session_data"]);
  });

  it("does not let one full session affect another", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 2 } });
    const w = wire(adapter);
    const full = await newSession(w);
    const other = await newSession(w);
    expect((await importOne(w, full, "bank")).ok).toBe(true);
    expect((await importOne(w, full, "ledger")).ok).toBe(true);
    expect(await importOne(w, full, "bank", OTHER_SCOPE_ID)).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect((await importOne(w, other, "bank")).ok).toBe(true);
    expect(await adapter.imports.count(full)).toBe(2);
  });

  it("rejects with CAPACITY_EXCEEDED when the process-wide record limit is reached, without touching any session", async () => {
    const adapter = createInMemoryAdapter({ limits: { maxAuditRecordsPerSession: 10, maxStoredAuditRecords: 2 } });
    const w = wire(adapter);
    const a = await newSession(w);
    const b = await newSession(w);
    expect((await importOne(w, a, "bank")).ok).toBe(true);
    expect((await importOne(w, a, "ledger")).ok).toBe(true);
    expect(await importOne(w, b, "bank")).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await adapter.imports.count(b)).toBe(0);
    expect(await adapter.audit.list(b)).toEqual([]);
    expect(adapter.usage().storedAuditRecords).toBe(2);
    // Erasing session a frees room (one deletion record stays): session b can import again.
    expect((await deleteSessionData(w.sessionDeps, a)).ok).toBe(true);
    expect((await importOne(w, b, "bank")).ok).toBe(true);
  });
});
