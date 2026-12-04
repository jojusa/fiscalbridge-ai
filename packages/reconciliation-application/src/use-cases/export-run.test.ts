import {
  AuditRecordSchema,
  RunExportSchema,
  parseContractJson,
  validate,
  type AuditRecord,
  type Match,
  type ReconciliationRun,
} from "@fiscalbridge/financial-contracts";
import { readCsv } from "@fiscalbridge/reconciliation-importers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BANK_HEADER,
  LEDGER_HEADER,
  NOW,
  OTHER_SESSION,
  SESSION,
  createHarness,
  importLines,
  key,
  runOf,
  type RunHarness,
} from "../../test/run-harness.js";
import { approveMatch, type DecideMatchDeps } from "./decide-match.js";
import { exportFileName, exportRun, type ExportRunDeps } from "./export-run.js";
import { sessionActorHash } from "./session.js";

/*
 * Scenario (COP, default Rule_Config):
 *  - X1 ↔ Y1 / Y2: one bank movement with two R3 candidates → Ambiguous_Match,
 *    two Pending_Review Matches.
 *  - BIG ↔ BIG: R1_EXACT on 99,999,999,999,999.99 (Minor_Units above 2^53), Auto_Reconciled.
 */
const BIG_TEXT = "99999999999999.99";
const BIG_MINOR = 9_999_999_999_999_999n;
const BANK = [BANK_HEADER, "2026-01-05,100.00,X1,Ambiguous bank", `2026-01-10,${BIG_TEXT},BIG,Large transfer`];
const LEDGER = [
  LEDGER_HEADER,
  "2026-01-05,100.00,,Y1,Ambiguous ledger one",
  "2026-01-06,100.00,,Y2,Ambiguous ledger two",
  `2026-01-10,${BIG_TEXT},,BIG,Large transfer`,
];

let h: RunHarness;
let deps: ExportRunDeps;
let decideDeps: DecideMatchDeps;
let runId: string;

beforeEach(async () => {
  h = createHarness();
  deps = { runs: h.store.runs, decisions: h.store.decisions, audit: h.audit, clock: h.clock, ids: h.importDeps.ids };
  decideDeps = { ...deps, idempotency: h.store.idempotency };
  const bankImportId = await importLines(h, "bank", BANK);
  const ledgerImportId = await importLines(h, "ledger", LEDGER);
  runId = await runOf(h, { bankImportId, ledgerImportId });
});

async function storedRun(): Promise<ReconciliationRun> {
  const run = await h.store.runs.get(SESSION, runId);
  if (run === undefined) throw new Error("run missing");
  return run;
}

function matchOf(run: ReconciliationRun, bankRef: string, ledgerRef: string): Match {
  const bank = run.bankImport.movements.find((m) => m.originalReference === bankRef);
  const ledger = run.ledgerImport.movements.find((m) => m.originalReference === ledgerRef);
  const match = run.result.matches.find((m) => m.bankMovementId === bank?.movementId && m.ledgerMovementId === ledger?.movementId);
  if (match === undefined) throw new Error(`no match ${bankRef} ↔ ${ledgerRef}`);
  return match;
}

async function approveX1Y1(): Promise<string> {
  const matchId = matchOf(await storedRun(), "X1", "Y1").matchId;
  const approved = await approveMatch(decideDeps, {
    sessionId: SESSION,
    runId,
    matchId,
    reason: "Same invoice",
    expectedRunVersion: 0,
    idempotencyKey: key(100),
  });
  if (!approved.ok) throw new Error(`approve failed: ${approved.error}`);
  return matchId;
}

function exportAudit(sessionId = SESSION): AuditRecord[] {
  return (h.audit.records.get(sessionId) ?? []).filter((record) => record.action === "export_run");
}

/** CSV rows keyed by `movement_id`, as header → value records. */
function csvRows(body: string): Map<string, Record<string, string>> {
  const parsed = readCsv(new TextEncoder().encode(body), ",");
  if (!parsed.ok) throw new Error(`export CSV unreadable: ${parsed.error}`);
  const names = parsed.value.header.fields;
  const rows = new Map<string, Record<string, string>>();
  for (const row of parsed.value.rows) {
    const record = Object.fromEntries(names.map((name, index) => [name, row.fields[index] ?? ""]));
    rows.set(record.movement_id ?? "", record);
  }
  return rows;
}

describe("exportRun CSV (Requirement 13.1)", () => {
  it("reflects an approve decision: Manually_Reconciled, Superseded sibling and latest decision", async () => {
    const approved = await approveX1Y1();
    const run = await storedRun();
    const exported = await exportRun(deps, { sessionId: SESSION, runId, format: "csv" });
    if (!exported.ok) throw new Error(`unexpected ${exported.error}`);

    expect(exported.value).toMatchObject({
      runId,
      runVersion: 1,
      format: "csv",
      filename: `${runId}-reconciliation.csv`,
      contentType: "text/csv; charset=utf-8",
    });
    const rows = csvRows(exported.value.body);
    expect(rows.size).toBe(run.bankImport.movements.length + run.ledgerImport.movements.length);

    const x1 = matchOf(run, "X1", "Y1");
    expect(rows.get(x1.bankMovementId)).toMatchObject({
      source: "bank",
      movement_status: "Manually_Reconciled",
      match_id: approved,
      match_status: "Manually_Reconciled",
      counterpart_movement_id: x1.ledgerMovementId,
      latest_manual_decision: "approve",
    });
    const sibling = matchOf(run, "X1", "Y2");
    expect(rows.get(sibling.ledgerMovementId)).toMatchObject({ movement_status: "Unmatched", match_status: "Superseded" });

    const big = matchOf(run, "BIG", "BIG");
    expect(rows.get(big.bankMovementId)).toMatchObject({
      movement_status: "Auto_Reconciled",
      normalized_amount: BIG_TEXT,
      original_amount_text: BIG_TEXT,
      latest_manual_decision: "",
    });
  });
});

describe("exportRun JSON (Requirement 13.2)", () => {
  it("round-trips to the stored run and its decisions, Minor_Units as strings above 2^53", async () => {
    await approveX1Y1();
    const exported = await exportRun(deps, { sessionId: SESSION, runId, format: "json" });
    if (!exported.ok) throw new Error(`unexpected ${exported.error}`);
    expect(exported.value).toMatchObject({ filename: `${runId}-reconciliation.json`, contentType: "application/json", runVersion: 1 });

    const parsed = parseContractJson(RunExportSchema, exported.value.body);
    if (!parsed.ok) throw new Error(`export JSON invalid: ${JSON.stringify(parsed.issues)}`);
    expect(parsed.value).toEqual({
      contractVersion: 1,
      run: await storedRun(),
      manualDecisions: await h.store.decisions.list(SESSION, runId),
    });
    expect(parsed.value.manualDecisions).toHaveLength(1);
    expect(parsed.value.run.result.matches.map((m) => m.status)).toContain("Manually_Reconciled");

    const raw = JSON.parse(exported.value.body) as { run: { bankImport: { movements: { signedAmount: { minorUnits: unknown } }[] } } };
    const minorUnits = raw.run.bankImport.movements.map((m) => m.signedAmount.minorUnits);
    expect(minorUnits.every((value) => typeof value === "string")).toBe(true);
    expect(minorUnits).toContain(BIG_MINOR.toString());
    expect(BIG_MINOR > 2n ** 53n).toBe(true);
  });

  it("leaves out a decision whose Run_Version is newer than the exported run", async () => {
    const before = await storedRun();
    await approveX1Y1();
    // Simulate a decision committed between reading the run and its decisions.
    const newerRuns = { ...deps.runs, get: () => Promise.resolve(before) };
    const exported = await exportRun({ ...deps, runs: newerRuns }, { sessionId: SESSION, runId, format: "json" });
    if (!exported.ok) throw new Error(`unexpected ${exported.error}`);
    const parsed = parseContractJson(RunExportSchema, exported.value.body);
    if (!parsed.ok) throw new Error("export JSON invalid");
    expect(parsed.value.run.runVersion).toBe(0);
    expect(parsed.value.manualDecisions).toEqual([]);
  });
});

describe("exportRun errors and audit (Requirements 14.3, 16.1)", () => {
  it("audits a successful export with the Requirement 16.1 fields only", async () => {
    await exportRun(deps, { sessionId: SESSION, runId, format: "csv" });
    const records = exportAudit();
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(validate(AuditRecordSchema, record).ok).toBe(true);
    expect(record).toEqual({
      recordId: expect.any(String) as unknown,
      timestamp: NOW,
      actor: sessionActorHash(SESSION),
      action: "export_run",
      entityIds: [runId],
      runVersion: 0,
      outcomeCode: "OK",
    });
  });

  it("reports another session's run as RUN_NOT_FOUND and audits it in the caller's session", async () => {
    const exported = await exportRun(deps, { sessionId: OTHER_SESSION, runId, format: "json" });
    expect(exported).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
    expect(exportAudit(OTHER_SESSION)).toMatchObject([{ entityIds: [runId], outcomeCode: "RUN_NOT_FOUND" }]);
    expect(exportAudit(OTHER_SESSION)[0]).not.toHaveProperty("runVersion");
    expect(exportAudit(SESSION)).toEqual([]);
  });

  it("rejects an unknown format with EXPORT_FORMAT_INVALID", async () => {
    const exported = await exportRun(deps, { sessionId: SESSION, runId, format: "xlsx" });
    expect(exported).toEqual({ ok: false, error: "EXPORT_FORMAT_INVALID" });
    expect(exportAudit()).toMatchObject([{ entityIds: [runId], outcomeCode: "EXPORT_FORMAT_INVALID" }]);
  });

  it("rejects a malformed Run ID with RUN_ID_INVALID and no entity IDs", async () => {
    const exported = await exportRun(deps, { sessionId: SESSION, runId: "../etc/passwd", format: "csv" });
    expect(exported).toEqual({ ok: false, error: "RUN_ID_INVALID" });
    expect(exportAudit()).toMatchObject([{ entityIds: [], outcomeCode: "RUN_ID_INVALID" }]);
  });

  it("rejects a malformed session ID without auditing", async () => {
    const exported = await exportRun(deps, { sessionId: "short", runId, format: "csv" });
    expect(exported).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(exportAudit()).toEqual([]);
  });

  it("returns SESSION_NOT_FOUND and no body when the session is gone before the audit append", async () => {
    h.sessions.delete(SESSION);
    const exported = await exportRun(deps, { sessionId: SESSION, runId, format: "csv" });
    expect(exported).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });
});

describe("exportFileName (Requirement 13.4)", () => {
  it("uses only the Run ID and the fixed suffix, replacing characters unsafe in file names", () => {
    expect(exportFileName("run-1", "csv")).toBe("run-1-reconciliation.csv");
    expect(exportFileName("run:2", "json")).toBe("run_2-reconciliation.json");
  });
});
