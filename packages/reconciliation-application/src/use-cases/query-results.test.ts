import { formatMoney, type ManualDecision, type ReconciliationRun } from "@fiscalbridge/financial-contracts";
import { applyDecision } from "@fiscalbridge/reconciliation-core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BANK_HEADER,
  LEDGER_HEADER,
  NOW,
  OTHER_SESSION,
  SESSION,
  createHarness,
  importDemo,
  importLines,
  key,
  runOf,
  type RunHarness,
} from "../../test/run-harness.js";
import { MAX_SEARCH_LENGTH, PAGE_SIZE, type MovementQuery } from "./query-input.js";
import {
  getDashboard,
  getImport,
  getMatchDetail,
  getRun,
  listAnomalies,
  listMatches,
  listMovements,
  listPendingMovements,
  listRuns,
} from "./query-results.js";
import { sessionActorHash } from "./session.js";

let h: RunHarness;

beforeEach(() => {
  h = createHarness();
});

async function demoRun(): Promise<ReconciliationRun> {
  const runId = await runOf(h, await importDemo(h));
  const run = await h.store.runs.get(SESSION, runId);
  if (run === undefined) throw new Error("run missing");
  return run;
}

/** A run with `bankRows` bank lines (after the header) and one ledger line. */
async function smallRun(bankRows: readonly string[], ledgerRows: readonly string[] = ["2026-02-01,7.00,,LED-1,Ledger only"]): Promise<string> {
  const header = bankRows[0]?.split(",").length === 5 ? "date,amount,currency,reference,description" : BANK_HEADER;
  const bankImportId = await importLines(h, "bank", [header, ...bankRows]);
  const ledgerImportId = await importLines(h, "ledger", [LEDGER_HEADER, ...ledgerRows]);
  return runOf(h, { bankImportId, ledgerImportId });
}

async function movements(runId: string, query: MovementQuery = {}) {
  const listed = await listMovements(h.queryDeps, { sessionId: SESSION, runId, query });
  if (!listed.ok) throw new Error(`listMovements failed: ${listed.error}`);
  return listed.value.page;
}

describe("listRuns (Requirement 11.5)", () => {
  it("reports no latest run for an empty session, then the latest created run", async () => {
    expect(await listRuns(h.queryDeps, { sessionId: SESSION })).toEqual({ ok: true, value: { runs: [], latestRunId: null } });
    const run = await demoRun();
    const listed = await listRuns(h.queryDeps, { sessionId: SESSION });
    expect(listed.ok && listed.value.latestRunId).toBe(run.runId);
    expect(listed.ok && listed.value.runs[0]).toMatchObject({ runId: run.runId, runVersion: 0, bankImport: { totalRows: 34, rejectedRows: 5 } });
    expect(await listRuns(h.queryDeps, { sessionId: "bad id" })).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
  });
});

describe("getImport and getRun (Requirement 14.3)", () => {
  it("returns the stored import and run of the session only", async () => {
    const { bankImportId, ledgerImportId } = await importDemo(h);
    const record = await getImport(h, { sessionId: SESSION, importId: bankImportId });
    expect(record.ok && record.value.importId).toBe(bankImportId);
    expect(record.ok && record.value.importResult.profile.source).toBe("bank");
    for (const input of [
      { sessionId: OTHER_SESSION, importId: bankImportId },
      { sessionId: SESSION, importId: "no such import" },
      { sessionId: SESSION, importId: "missing-import" },
    ]) {
      expect(await getImport(h, input)).toEqual({ ok: false, error: "IMPORT_NOT_FOUND" });
    }
    expect(await getImport(h, { sessionId: "bad id", importId: bankImportId })).toEqual({ ok: false, error: "SESSION_ID_INVALID" });

    const runId = await runOf(h, { bankImportId, ledgerImportId });
    const run = await getRun(h.queryDeps, { sessionId: SESSION, runId });
    expect(run.ok && run.value.runId).toBe(runId);
    expect(run.ok && run.value.result.summaryByCurrency).toEqual((await h.store.runs.get(SESSION, runId))?.result.summaryByCurrency);
    expect(await getRun(h.queryDeps, { sessionId: OTHER_SESSION, runId })).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
  });
});

describe("getDashboard (Requirements 11.2, 11.3, 11.4, 1.5)", () => {
  it("returns the run summary per currency with exact Money and decimal strings", async () => {
    const run = await demoRun();
    const dashboard = await getDashboard(h.queryDeps, { sessionId: SESSION, runId: run.runId });
    if (!dashboard.ok) throw new Error(dashboard.error);
    const currencies = dashboard.value.currencies.map((entry) => entry.currency);
    expect(currencies).toEqual(Object.keys(run.result.summaryByCurrency).sort());

    for (const view of dashboard.value.currencies) {
      const summary = run.result.summaryByCurrency[view.currency];
      if (summary === undefined) throw new Error("summary missing");
      expect(view.bankCount).toBe(summary.bankCount);
      expect(view.bankTotal).toEqual({ money: summary.bankTotal, decimal: formatMoney(summary.bankTotal) });
      expect(view.reconciledAmount.money).toEqual(summary.reconciledAmount);
      expect(view.pendingAmount.decimal).toBe(formatMoney(summary.pendingAmount));
      expect(view.reconciliationRate).toBe(summary.reconciliationRate);
      expect(view.anomalyCounts).toHaveLength(8);
      expect(view.bankByStatus.map((entry) => entry.status)).toEqual(["Auto_Reconciled", "Manually_Reconciled", "Pending_Review", "Unmatched"]);

      // The timeline splits exactly the same reconciled and pending bank amounts by date.
      const points = dashboard.value.timeline.find((entry) => entry.currency === view.currency)?.points ?? [];
      const reconciled = points.reduce((sum, point) => sum + point.reconciled.money.minorUnits, 0n);
      const pending = points.reduce((sum, point) => sum + point.pending.money.minorUnits, 0n);
      expect(reconciled).toBe(summary.reconciledAmount.minorUnits);
      expect(pending).toBe(summary.pendingAmount.minorUnits);
      expect(points.map((point) => point.date)).toEqual([...points.map((point) => point.date)].sort());
    }
    expect(dashboard.value.showTimeline).toBe(true);
  });

  it("precomputes timeline bar lengths in basis points of the largest daily total, exactly", async () => {
    // Bank: 2026-02-01 reconciled 30.00 (R1 with the ledger line) and pending 10.00;
    // 2026-02-02 pending 2^53 + 1 minor units, the largest daily total.
    const big = 9007199254740993n;
    const runId = await smallRun(
      ["2026-02-01,30.00,A-1,One", "2026-02-01,-10.00,B-2,Two", `2026-02-02,${formatMoney({ minorUnits: big, currency: "COP", scale: 2 })},C-3,Three`],
      ["2026-02-01,30.00,,A-1,One"],
    );
    const dashboard = await getDashboard(h.queryDeps, { sessionId: SESSION, runId });
    if (!dashboard.ok) throw new Error(dashboard.error);
    const points = dashboard.value.timeline[0]?.points ?? [];
    expect(points.map((point) => point.date)).toEqual(["2026-02-01", "2026-02-02"]);
    const [first, second] = points;
    expect(first?.reconciled.money.minorUnits).toBe(3000n);
    expect(first?.pending.money.minorUnits).toBe(1000n);
    // floor(3000 * 10000 / big) = 0 and floor(1000 * 10000 / big) = 0; the largest day is a full bar.
    expect(first?.reconciledBarBps).toBe(Number((3000n * 10_000n) / big));
    expect(first?.pendingBarBps).toBe(Number((1000n * 10_000n) / big));
    expect(second).toMatchObject({ reconciledBarBps: 0, pendingBarBps: 10_000 });
    for (const point of points) {
      expect(Number.isInteger(point.reconciledBarBps) && Number.isInteger(point.pendingBarBps)).toBe(true);
      expect(point.reconciledBarBps + point.pendingBarBps).toBeLessThanOrEqual(10_000);
    }
  });

  it("gives proportional bar lengths and zero bars for a currency without bank amounts on a date", async () => {
    const runId = await smallRun(
      ["2026-02-01,30.00,A-1,One", "2026-02-01,-10.00,B-2,Two", "2026-02-03,-20.00,C-3,Three"],
      ["2026-02-01,30.00,,A-1,One", "2026-02-02,7.00,,LED-1,Ledger only"],
    );
    const dashboard = await getDashboard(h.queryDeps, { sessionId: SESSION, runId });
    if (!dashboard.ok) throw new Error(dashboard.error);
    const points = dashboard.value.timeline[0]?.points ?? [];
    expect(points.map((point) => [point.date, point.reconciledBarBps, point.pendingBarBps])).toEqual([
      ["2026-02-01", 7500, 2500],
      ["2026-02-02", 0, 0],
      ["2026-02-03", 0, 5000],
    ]);
  });

  it("hides the timeline when the run data spans a single date", async () => {
    const runId = await smallRun(["2026-02-01,5.00,A-1,One"], ["2026-02-01,5.00,,A-1,One"]);
    const dashboard = await getDashboard(h.queryDeps, { sessionId: SESSION, runId });
    expect(dashboard.ok && dashboard.value.showTimeline).toBe(false);
    expect(dashboard.ok && dashboard.value.currencies[0]?.reconciliationRate).toBe("100.0");
  });
});

describe("listMovements: pagination (Requirement 11.6)", () => {
  const bankRows = Array.from({ length: 50 }, (_, i) => `2026-02-01,${String(i + 1)}.00,REF-${String(i + 1).padStart(3, "0")},Row ${String(i + 1)}`);

  it("splits 51 rows into a full page of 50 and a page of 1", async () => {
    const runId = await smallRun(bankRows);
    const first = await movements(runId);
    expect(first).toMatchObject({ page: 1, pageSize: PAGE_SIZE, totalRows: 51, totalPages: 2 });
    expect(first.rows).toHaveLength(50);
    const second = await movements(runId, { page: 2 });
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]?.source).toBe("ledger");
    expect((await movements(runId, { page: 3 })).rows).toEqual([]);
  });

  it("fits exactly 50 rows on one page", async () => {
    const runId = await smallRun(bankRows);
    const bankOnly = await movements(runId, { source: "bank" });
    expect(bankOnly).toMatchObject({ totalRows: 50, totalPages: 1 });
    expect(bankOnly.rows).toHaveLength(50);
    expect((await movements(runId, { source: "bank", page: 2 })).rows).toEqual([]);
  });
});

describe("listMovements: sorting (Requirement 11.6, financial invariant 1)", () => {
  it("sorts amounts above 2^53 Minor_Units exactly and breaks ties by Movement_ID", async () => {
    const runId = await smallRun([
      "2026-02-01,90071992547409.93,BIG-3,Big three",
      "2026-02-02,90071992547409.91,BIG-1,Big one",
      "2026-02-03,-90071992547409.92,BIG-N,Big negative",
      "2026-02-04,90071992547409.92,BIG-2,Big two",
      "2026-02-05,90071992547409.92,BIG-2B,Big two again",
    ]);
    const ascending = await movements(runId, { source: "bank", sortBy: "amount" });
    expect(ascending.rows.map((row) => row.signedAmount.money.minorUnits)).toEqual([
      -9007199254740992n,
      9007199254740991n,
      9007199254740992n,
      9007199254740992n,
      9007199254740993n,
    ]);
    expect(ascending.rows.map((row) => row.signedAmount.decimal)).toContain("90071992547409.93");
    const ties = ascending.rows.filter((row) => row.signedAmount.money.minorUnits === 9007199254740992n).map((row) => row.movementId);
    expect(ties).toEqual([...ties].sort());

    const descending = await movements(runId, { source: "bank", sortBy: "amount", sortDirection: "desc" });
    expect(descending.rows.map((row) => row.signedAmount.money.minorUnits)).toEqual([
      9007199254740993n,
      9007199254740992n,
      9007199254740992n,
      9007199254740991n,
      -9007199254740992n,
    ]);
    // Ties keep ascending Movement_ID order in both directions.
    expect(descending.rows.slice(1, 3).map((row) => row.movementId)).toEqual(ties);
  });

  it("groups amounts by currency before comparing them", async () => {
    const runId = await smallRun(["2026-02-01,1,JPY,J-1,Yen", "2026-02-01,999.00,COP,C-1,Peso", "2026-02-01,2.00,USD,U-1,Dollar"]);
    const sorted = await movements(runId, { source: "bank", sortBy: "amount" });
    expect(sorted.rows.map((row) => row.signedAmount.money.currency)).toEqual(["COP", "JPY", "USD"]);
  });
});

describe("listMovements: search and filters (Requirement 11.6)", () => {
  it("searches Movement_ID, External_ID, reference and description as a literal, case-insensitive substring", async () => {
    const run = await demoRun();
    const byReference = await movements(run.runId, { search: "fv-0415" });
    expect(byReference.totalRows).toBeGreaterThan(0);
    expect(byReference.rows.every((row) => row.originalReference.toUpperCase().includes("FV-0415") || row.description.includes("FV-0415"))).toBe(true);
    const externalId = run.bankImport.movements.at(-1)?.externalId ?? "";
    const byExternalId = await movements(run.runId, { search: externalId.toLowerCase() });
    expect(byExternalId.rows.map((row) => row.externalId)).toContain(externalId);
    expect(byExternalId.rows.every((row) => (row.externalId ?? "").includes(externalId))).toBe(true);
    const byId = run.bankImport.movements[0]?.movementId ?? "";
    expect((await movements(run.runId, { search: byId })).rows.map((row) => row.movementId)).toEqual([byId]);
    expect((await movements(run.runId, { search: ".*" })).totalRows).toBe(0);
    expect((await movements(run.runId, { search: "   " })).totalRows).toBe(Object.keys(run.result.movementStatus).length);
  });

  it("filters by source, Direction, currency, date range and absolute amount range", async () => {
    const runId = await smallRun([
      "2026-02-01,10.00,COP,A-1,In small",
      "2026-02-02,-50.00,COP,A-2,Out medium",
      "2026-02-03,500.00,COP,A-3,In large",
      "2026-02-04,50.00,USD,A-4,Dollar",
    ]);
    expect((await movements(runId, { source: "bank", direction: "Outflow" })).rows.map((row) => row.originalReference)).toEqual(["A-2"]);
    expect((await movements(runId, { currency: "USD" })).rows.map((row) => row.originalReference)).toEqual(["A-4"]);
    expect(
      (await movements(runId, { source: "bank", dateFrom: "2026-02-02", dateTo: "2026-02-03" })).rows.map((row) => row.originalReference),
    ).toEqual(["A-2", "A-3"]);
    expect(
      (await movements(runId, { source: "bank", currency: "COP", amountMin: "10.005", amountMax: "500" })).rows.map((row) => row.originalReference),
    ).toEqual(["A-2", "A-3"]);
    expect((await movements(runId, { source: "bank", currency: "COP", amountMax: "10.009" })).rows.map((row) => row.originalReference)).toEqual([
      "A-1",
    ]);
  });

  it("filters by Movement_Status and Anomaly_Type", async () => {
    const run = await demoRun();
    const auto = await movements(run.runId, { statuses: ["Auto_Reconciled"] });
    expect(auto.totalRows).toBeGreaterThan(0);
    expect(auto.rows.every((row) => row.status === "Auto_Reconciled" && row.activeMatchIds.length === 1)).toBe(true);
    const fees = await movements(run.runId, { anomalyTypes: ["Possible_Bank_Fee"] });
    const feeAnomalies = run.result.anomalies.filter((anomaly) => anomaly.type === "Possible_Bank_Fee");
    expect(fees.totalRows).toBe(new Set(feeAnomalies.flatMap((anomaly) => anomaly.movementIds)).size);
    expect(fees.rows.every((row) => row.anomalyTypes.includes("Possible_Bank_Fee"))).toBe(true);
  });

  it.each<[string, MovementQuery]>([
    ["search too long", { search: "x".repeat(MAX_SEARCH_LENGTH + 1) }],
    ["amount range without currency", { amountMin: "1" }],
    ["malformed amount bound", { currency: "COP", amountMin: "1e5" }],
    ["inverted date range", { dateFrom: "2026-02-05", dateTo: "2026-02-01" }],
    ["impossible date", { dateFrom: "2026-02-30" }],
    ["page 0", { page: 0 }],
    ["unknown sort field", { sortBy: "amountFloat" as never }],
    ["unknown filter key", { regex: ".*" } as never],
  ])("returns QUERY_INVALID for %s", async (_label, query) => {
    const runId = await smallRun(["2026-02-01,1.00,A-1,One"]);
    expect(await listMovements(h.queryDeps, { sessionId: SESSION, runId, query })).toEqual({ ok: false, error: "QUERY_INVALID" });
  });
});

function decision(overrides: Partial<ManualDecision> & Pick<ManualDecision, "kind" | "matchId">): ManualDecision {
  return {
    contractVersion: 1,
    reason: "Checked against the bank statement",
    actor: sessionActorHash(SESSION),
    timestamp: NOW,
    expectedRunVersion: 0,
    idempotencyKey: key(90),
    ...overrides,
  };
}

/** Reverses the first Auto_Reconciled Match of the demo run and records the decision, as task 9.7 will. */
async function reversedDemoRun(): Promise<{ run: ReconciliationRun; matchId: string }> {
  const run = await demoRun();
  const target = run.result.matches.find((match) => match.status === "Auto_Reconciled");
  if (target === undefined) throw new Error("demo has no Auto_Reconciled match");
  const applied = applyDecision(run.result, { kind: "reverse", matchId: target.matchId }, {
    bank: run.bankImport.movements,
    ledger: run.ledgerImport.movements,
  });
  if (!applied.ok) throw new Error(applied.error);
  const next = { ...run, result: applied.value.result, runVersion: 1 };
  h.store.replaceRun(SESSION, next);
  h.store.seedDecisions(SESSION, run.runId, [decision({ kind: "reverse", matchId: target.matchId, reason: "Wrong pairing" })]);
  return { run: next, matchId: target.matchId };
}

describe("getMatchDetail (Requirement 9.4)", () => {
  it("returns both movements, Evidence, derived fields and the decision history in commit order", async () => {
    const run = await demoRun();
    const match = run.result.matches.find((candidate) => candidate.status === "Pending_Review" && candidate.evidence.amountDifference !== undefined);
    if (match === undefined) throw new Error("no pending match");
    h.store.seedDecisions(SESSION, run.runId, [
      decision({ kind: "approve", matchId: match.matchId, reason: "First" }),
      decision({ kind: "reject", matchId: run.result.matches.find((m) => m.matchId !== match.matchId)?.matchId ?? "", reason: "Other" }),
      decision({ kind: "reverse", matchId: match.matchId, reason: "Second", expectedRunVersion: 2, timestamp: "2026-12-01T09:00:00.000Z" }),
    ]);

    const detail = await getMatchDetail(h.queryDeps, { sessionId: SESSION, runId: run.runId, matchId: match.matchId });
    if (!detail.ok) throw new Error(detail.error);
    const view = detail.value;
    const bank = run.bankImport.movements.find((movement) => movement.movementId === match.bankMovementId);
    expect(view).toMatchObject({ matchId: match.matchId, ruleId: match.ruleId, status: "Pending_Review", allowedDecisions: ["approve", "reject"] });
    expect(view.evidence).toEqual(match.evidence);
    expect(view.bank.originalValues).toEqual(bank?.originalValues);
    expect(view.bank.originalAmountText).toBe(bank?.originalAmountText);
    expect(view.ledger.movementId).toBe(match.ledgerMovementId);
    expect(view.amountDifference?.money).toEqual(match.evidence.amountDifference);
    expect(view.dateDifferenceDays).toBe(match.evidence.dateDifferenceDays);
    expect(view.decisions.map((entry) => [entry.kind, entry.reason, entry.runVersion])).toEqual([
      ["approve", "First", 1],
      ["reverse", "Second", 3],
    ]);
    expect(JSON.stringify(view.decisions, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(key(90));
  });

  it("returns MATCH_NOT_FOUND for an unknown Match ID", async () => {
    const run = await demoRun();
    expect(await getMatchDetail(h.queryDeps, { sessionId: SESSION, runId: run.runId, matchId: "nope" })).toEqual({
      ok: false,
      error: "MATCH_NOT_FOUND",
    });
  });
});

describe("listPendingMovements (Requirement 8.10)", () => {
  it("lists movements freed by a Reversal with the Reversal history", async () => {
    const { run, matchId } = await reversedDemoRun();
    const pending = await listPendingMovements(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { search: "" } });
    if (!pending.ok) throw new Error(pending.error);
    const match = run.result.matches.find((candidate) => candidate.matchId === matchId);
    expect(match?.status).toBe("Reversed");
    expect(pending.value.run.runVersion).toBe(1);
    expect(pending.value.reversalHistory).toEqual([
      {
        matchId,
        ruleId: match?.ruleId,
        bankMovementId: match?.bankMovementId,
        ledgerMovementId: match?.ledgerMovementId,
        reason: "Wrong pairing",
        actor: sessionActorHash(SESSION),
        timestamp: NOW,
        runVersion: 1,
      },
    ]);
    const all = await listPendingMovements(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { page: 1 } });
    if (!all.ok) throw new Error(all.error);
    expect(all.value.page.rows.every((row) => row.status === "Pending_Review" || row.status === "Unmatched")).toBe(true);
    const freed = all.value.page.rows.filter((row) => row.freedByReversal).map((row) => row.movementId).sort();
    expect(freed).toEqual([match?.bankMovementId, match?.ledgerMovementId].sort());
    expect(all.value.page.rows.find((row) => row.freedByReversal)?.reversedMatchIds).toEqual([matchId]);

    // freedMovements lists the freed movements regardless of filters and pages.
    const filtered = await listPendingMovements(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { search: "no such text" } });
    if (!filtered.ok) throw new Error(filtered.error);
    expect(filtered.value.page.rows).toEqual([]);
    expect(filtered.value.freedMovements.map((row) => row.movementId)).toEqual([match?.bankMovementId, match?.ledgerMovementId]);
    expect(filtered.value.freedMovements.every((row) => row.freedByReversal && row.reversedMatchIds.includes(matchId))).toBe(true);
  });

  it("has no freed movements before any Reversal", async () => {
    const run = await demoRun();
    const pending = await listPendingMovements(h.queryDeps, { sessionId: SESSION, runId: run.runId });
    expect(pending.ok && pending.value.freedMovements).toEqual([]);
  });

  it("rejects a status filter, which the pending screen fixes", async () => {
    const run = await demoRun();
    expect(
      await listPendingMovements(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { statuses: ["Auto_Reconciled"] } as never }),
    ).toEqual({ ok: false, error: "QUERY_INVALID" });
  });
});

describe("listMatches and listAnomalies", () => {
  it("filters Matches by status and orders them by rule priority", async () => {
    const run = await demoRun();
    const listed = await listMatches(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { statuses: ["Pending_Review"] } });
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.value.page.totalRows).toBe(run.result.matches.filter((match) => match.status === "Pending_Review").length);
    expect(listed.value.page.rows.every((row) => row.status === "Pending_Review" && row.allowedDecisions.includes("approve"))).toBe(true);
    const rules = listed.value.page.rows.map((row) => row.ruleId);
    expect(rules).toEqual([...rules].sort());
  });

  it("filters anomalies by type and lists their movements", async () => {
    const run = await demoRun();
    const listed = await listAnomalies(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { types: ["Ambiguous_Match"] } });
    if (!listed.ok) throw new Error(listed.error);
    const expected = run.result.anomalies.filter((anomaly) => anomaly.type === "Ambiguous_Match");
    expect(listed.value.page.totalRows).toBe(expected.length);
    expect(listed.value.page.rows.every((row) => row.type === "Ambiguous_Match" && row.movements.length >= 2)).toBe(true);
    expect(listed.value.page.rows.every((row) => row.candidateTotal !== undefined)).toBe(true);
  });

  it("counts anomalies per type over the whole run and links each anomaly to the Matches of its movements", async () => {
    const run = await demoRun();
    const listed = await listAnomalies(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { types: ["Amount_Difference"] } });
    if (!listed.ok) throw new Error(listed.error);
    // typeCounts ignores the type filter.
    expect(listed.value.typeCounts.map((entry) => entry.type)).toHaveLength(8);
    for (const entry of listed.value.typeCounts) {
      expect(entry.count).toBe(run.result.anomalies.filter((anomaly) => anomaly.type === entry.type).length);
    }
    for (const row of listed.value.page.rows) {
      const anomaly = run.result.anomalies.find((candidate) => candidate.anomalyId === row.anomalyId);
      const movementIds = new Set(anomaly?.movementIds);
      const expected = run.result.matches
        .filter((match) => movementIds.has(match.bankMovementId) || movementIds.has(match.ledgerMovementId))
        .map((match) => match.matchId);
      expect([...row.relatedMatchIds].sort()).toEqual([...expected].sort());
      // Every Amount_Difference anomaly belongs to its R4 Match.
      expect(row.relatedMatchIds.length).toBeGreaterThan(0);
    }

    const unmatched = await listAnomalies(h.queryDeps, { sessionId: SESSION, runId: run.runId, query: { types: ["Unmatched_Bank_Movement"] } });
    if (!unmatched.ok) throw new Error(unmatched.error);
    expect(unmatched.value.page.rows.length).toBeGreaterThan(0);
    expect(unmatched.value.page.rows.every((row) => row.relatedMatchIds.length === 0)).toBe(true);
  });
});

describe("session isolation (Requirements 14.2, 14.3)", () => {
  it("answers RUN_NOT_FOUND for another session's run, a missing run and a malformed Run ID", async () => {
    const run = await demoRun();
    const other = { sessionId: OTHER_SESSION, runId: run.runId };
    const notFound = { ok: false, error: "RUN_NOT_FOUND" };
    expect(await getDashboard(h.queryDeps, other)).toEqual(notFound);
    expect(await listMovements(h.queryDeps, other)).toEqual(notFound);
    expect(await listPendingMovements(h.queryDeps, other)).toEqual(notFound);
    expect(await listMatches(h.queryDeps, other)).toEqual(notFound);
    expect(await listAnomalies(h.queryDeps, other)).toEqual(notFound);
    const matchId = run.result.matches[0]?.matchId ?? "";
    expect(await getMatchDetail(h.queryDeps, { ...other, matchId })).toEqual(notFound);
    expect(await getDashboard(h.queryDeps, { sessionId: SESSION, runId: "t-record-999999999999" })).toEqual(notFound);
    expect(await getDashboard(h.queryDeps, { sessionId: SESSION, runId: "../../etc" })).toEqual(notFound);
    expect(await listRuns(h.queryDeps, { sessionId: OTHER_SESSION })).toEqual({ ok: true, value: { runs: [], latestRunId: null } });
    expect(await getDashboard(h.queryDeps, { sessionId: "bad id", runId: run.runId })).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
  });
});
