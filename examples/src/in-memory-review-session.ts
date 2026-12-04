// A complete review session with the Application_Layer use cases and the In_Memory_Adapter, with no
// web app and no database:
//
//   create session -> import bank and ledger CSV -> create run -> read the dashboard ->
//   approve a pending match -> replay the same request -> stale version is refused ->
//   reverse the approval -> deterministic explanation -> export CSV -> delete the session data.
//
// The Clock and the ID generator are the deterministic test doubles of the package (`testing`), so
// two runs print the same IDs. Real code passes a system clock and a random ID generator instead.
import { readFileSync } from "node:fs";
import { MOVEMENT_STATUSES, type Result } from "@fiscalbridge/financial-contracts";
import {
  approveMatch,
  createRun,
  createSession,
  currencyIndicators,
  deleteSessionData,
  exportRun,
  getDashboard,
  getRun,
  importMovements,
  listAnomalies,
  listMatches,
  requestExplanation,
  reverseMatch,
  testing,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";

const DEMO_DIRECTORY = new URL("../../fixtures/demo/", import.meta.url);
const ACCOUNT_SCOPE = "DEMO-ACC-001";

interface ExpectedResults {
  readonly counts: { readonly matchesByStatus: Readonly<Record<string, number>> };
}

function expectOk<T, E extends string>(result: Result<T, E>, label: string): T {
  if (!result.ok) throw new Error(`${label} failed: ${result.error}`);
  return result.value;
}

function expectError<T, E extends string>(result: Result<T, E>, code: E, label: string): void {
  if (result.ok) throw new Error(`${label}: expected ${code}, but the call succeeded`);
  if (result.error !== code) throw new Error(`${label}: expected ${code}, got ${result.error}`);
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** A valid Idempotency_Key (UUID) for the n-th logical request of this example. */
function key(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

// Ports: the In_Memory_Adapter plus the deterministic Clock and ID generator.
const adapter = createInMemoryAdapter();
const clock = new testing.FixedClock("2026-12-01T08:00:00.000Z");
const ids = new testing.SequentialIdGenerator("example");
const session = { sessions: adapter.sessions, clock, ids };
const importing = { imports: adapter.imports, audit: adapter.audit, clock, ids };
const running = { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids };
const queries = { runs: adapter.runs, decisions: adapter.decisions };
const deciding = { runs: adapter.runs, decisions: adapter.decisions, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids };
const exporting = { runs: adapter.runs, decisions: adapter.decisions, audit: adapter.audit, clock, ids };
const explaining = { runs: adapter.runs, audit: adapter.audit, clock, ids, explainer: null };

const { sessionId } = expectOk(await createSession(session), "createSession");
console.log(`session ${sessionId}`);

// 1. Import both files with the profile that the importer proposes from the header row.
async function importDemoFile(source: "bank" | "ledger", accountScopeId: string) {
  const bytes = new Uint8Array(readFileSync(new URL(`${source}.csv`, DEMO_DIRECTORY)));
  const parsed = expectOk(readCsv(bytes, ","), `read ${source}.csv`);
  const { profile } = proposeProfileAndMapping(parsed.header.fields, source);
  return expectOk(await importMovements(importing, { sessionId, source, bytes, profile, accountScopeId }), `import ${source}`);
}
const bank = await importDemoFile("bank", ACCOUNT_SCOPE);
const ledger = await importDemoFile("ledger", ACCOUNT_SCOPE);
console.log(`bank rows ${String(bank.importResult.acceptedRows)} accepted, ledger rows ${String(ledger.importResult.acceptedRows)} accepted`);

// The same file with the same profile and scope in the same session returns the stored import.
const again = await importDemoFile("bank", ACCOUNT_SCOPE);
check(!again.created && again.importId === bank.importId, "a repeated import should return the existing Import_Result");

// 2. Create the run. The same Idempotency_Key returns the same run.
const created = expectOk(await createRun(running, { sessionId, bankImportId: bank.importId, ledgerImportId: ledger.importId, idempotencyKey: key(1) }), "createRun");
const replayedRun = expectOk(await createRun(running, { sessionId, bankImportId: bank.importId, ledgerImportId: ledger.importId, idempotencyKey: key(1) }), "createRun replay");
check(created.created && !replayedRun.created && replayedRun.run.runId === created.run.runId, "the same Idempotency_Key should return the existing run");
const runId = created.run.runId;
const ref = { sessionId, runId };

const expected = JSON.parse(readFileSync(new URL("expected-results-manifest.json", DEMO_DIRECTORY), "utf8")) as ExpectedResults;
const statusCounts: Record<string, number> = {};
for (const match of created.run.result.matches) statusCounts[match.status] = (statusCounts[match.status] ?? 0) + 1;
for (const [status, want] of Object.entries(expected.counts.matchesByStatus)) {
  check((statusCounts[status] ?? 0) === want, `matches ${status}: expected ${String(want)}, got ${String(statusCounts[status] ?? 0)}`);
}
console.log(`run ${runId}: ${String(created.run.result.matches.length)} matches, as in the Expected_Results_Manifest`);

// 3. The dashboard. Every figure comes from a use case; the chart splits come from `currencyIndicators`.
const dashboard = expectOk(await getDashboard(queries, ref), "getDashboard");
for (const figures of dashboard.currencies) {
  const indicators = currencyIndicators(figures);
  const statusTotal = figures.bankByStatus.reduce((sum, entry) => sum + entry.count, 0);
  check(MOVEMENT_STATUSES.length === figures.bankByStatus.length && statusTotal === figures.bankCount, `${figures.currency}: status counts add up to the bank count`);
  console.log(
    `${figures.currency}: bank ${String(figures.bankCount)}, reconciled ${figures.reconciledAmount.decimal}, pending ${figures.pendingAmount.decimal}, rate ${figures.reconciliationRate}%, count split ${String(indicators.count?.reconciledBps ?? "n/a")} bps`,
  );
}

// 4. Approve one pending match. The decision needs the Run_Version the reviewer saw.
const pending = expectOk(await listMatches(queries, { ...ref, query: { statuses: ["Pending_Review"] } }), "listMatches").page.rows;
const [first, second] = pending;
check(first !== undefined && second !== undefined, "the demo has at least two matches that wait for review");
check(first.allowedDecisions.includes("approve"), "a pending match can be approved");
const version0 = created.run.runVersion;
const approved = expectOk(
  await approveMatch(deciding, { ...ref, matchId: first.matchId, reason: "Example: amounts and references checked by the reviewer.", expectedRunVersion: version0, idempotencyKey: key(2) }),
  "approveMatch",
);
check(approved.runVersion === version0 + 1 && !approved.replayed, "an approval increments the Run_Version by 1");

// The same request again is a replay: nothing changes.
const replay = expectOk(
  await approveMatch(deciding, { ...ref, matchId: first.matchId, reason: "Example: amounts and references checked by the reviewer.", expectedRunVersion: version0, idempotencyKey: key(2) }),
  "approveMatch replay",
);
check(replay.replayed && replay.runVersion === approved.runVersion, "the same Idempotency_Key is a replay");

// A decision made on an old version is refused, and the state does not change.
expectError(
  await approveMatch(deciding, { ...ref, matchId: second.matchId, reason: "Example: decided on an old version.", expectedRunVersion: version0, idempotencyKey: key(3) }),
  "VERSION_CONFLICT",
  "stale approval",
);
const afterConflict = expectOk(await getRun(queries, ref), "getRun");
check(afterConflict.runVersion === approved.runVersion, "a refused decision leaves the Run_Version unchanged");

// 5. Reverse the approval. Nothing is deleted: the history keeps both decisions.
const reversed = expectOk(
  await reverseMatch(deciding, { ...ref, matchId: first.matchId, reason: "Example: the approval was a mistake.", expectedRunVersion: approved.runVersion, idempotencyKey: key(4) }),
  "reverseMatch",
);
check(reversed.runVersion === approved.runVersion + 1, "a reversal increments the Run_Version by 1");
console.log(`decisions: approve -> v${String(approved.runVersion)}, replay, stale refused, reverse -> v${String(reversed.runVersion)}`);

// 6. A deterministic explanation (`explainer: null`): no model is called.
const anomalies = expectOk(await listAnomalies(queries, ref), "listAnomalies").page.rows;
const [anomaly] = anomalies;
check(anomaly !== undefined, "the demo has anomalies");
const explanation = expectOk(await requestExplanation(explaining, { ...ref, anomalyId: anomaly.anomalyId }), "requestExplanation");
check(explanation.source === "Deterministic", "without an explainer the Explanation is deterministic");
console.log(`explanation of ${anomaly.type}: ${explanation.source}`);

// 7. Export, then erase the session data.
const exported = expectOk(await exportRun(exporting, { ...ref, format: "csv" }), "exportRun");
check(exported.body.length > 0 && exported.filename.startsWith(runId), "the export has content and a name built from the Run ID");
console.log(`export ${exported.filename}: ${String(exported.body.split("\n").length)} lines at Run_Version ${String(exported.runVersion)}`);

expectOk(await deleteSessionData(session, sessionId), "deleteSessionData");
expectError(await getRun(queries, ref), "RUN_NOT_FOUND", "run after the session was erased");
check(adapter.usage().activeSessions === 0, "no session remains after the data was deleted");
console.log("session data deleted; the run is gone");
