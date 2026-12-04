import { readFileSync } from "node:fs";
import { ReconciliationRunSchema, RunExportSchema, parseContractJson } from "@fiscalbridge/financial-contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as catchAll from "../src/app/api/[...path]/route";
import * as configDefaults from "../src/app/api/config/defaults/route";
import * as demo from "../src/app/api/demo/route";
import * as importById from "../src/app/api/imports/[importId]/route";
import * as importPropose from "../src/app/api/imports/propose/route";
import * as imports from "../src/app/api/imports/route";
import * as runAnomalies from "../src/app/api/runs/[runId]/anomalies/route";
import * as runDashboard from "../src/app/api/runs/[runId]/dashboard/route";
import * as runDecisions from "../src/app/api/runs/[runId]/decisions/route";
import * as runExplanations from "../src/app/api/runs/[runId]/explanations/route";
import * as runExport from "../src/app/api/runs/[runId]/export/route";
import * as runMatch from "../src/app/api/runs/[runId]/matches/[matchId]/route";
import * as runMatches from "../src/app/api/runs/[runId]/matches/route";
import * as runMovements from "../src/app/api/runs/[runId]/movements/route";
import * as runPending from "../src/app/api/runs/[runId]/pending/route";
import * as runById from "../src/app/api/runs/[runId]/route";
import * as runs from "../src/app/api/runs/route";
import * as sessionDelete from "../src/app/api/session/delete/route";
import { MAX_REQUEST_BODY_BYTES, SESSION_COOKIE_NAME } from "../src/server/http/constants";
import { installTestContainer, type InstalledContainer } from "../src/server/http/test-support";

/*
 * Route-level tests of the HTTP_API (task 12.6; Requirements 3.6, 9.7, 12.5,
 * 13.4, 14.3, 14.6, 17.2, 17.3, 17.7). The exported route handlers run
 * unchanged against a test container installed as the process container
 * (deterministic clock, in-memory adapter, AI_Mode deterministic). Each Client
 * keeps its own session cookie, like a browser.
 */

/** Any exported route handler (`Promise<never>` accepts every route's params type). */
type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteParams = Readonly<Record<string, string | readonly string[]>>;

const SAMPLES = new URL("../public/samples/", import.meta.url);
const bankCsv = readFileSync(new URL("bank.csv", SAMPLES));
const ledgerCsv = readFileSync(new URL("ledger.csv", SAMPLES));

let installed: InstalledContainer;
beforeEach(() => {
  installed = installTestContainer();
});
afterEach(() => {
  installed.restore();
});

interface CallOptions {
  readonly method?: string;
  readonly params?: RouteParams;
  readonly json?: unknown;
  readonly body?: BodyInit;
  readonly headers?: Record<string, string>;
}

class Client {
  sessionId: string | undefined;

  async call(handler: Handler, url: string, options: CallOptions = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    if (this.sessionId !== undefined) headers.set("cookie", `${SESSION_COOKIE_NAME}=${this.sessionId}`);
    let body = options.body;
    if (options.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.json);
    }
    const request = new Request(`http://localhost${url}`, { method: options.method ?? (body === undefined ? "GET" : "POST"), headers, ...(body === undefined ? {} : { body }) });
    const response = await handler(request, { params: Promise.resolve(options.params ?? {}) as Promise<never> });
    for (const cookie of response.headers.getSetCookie()) {
      const match = new RegExp(`^${SESSION_COOKIE_NAME}=([^;]*)`).exec(cookie);
      if (match !== null) this.sessionId = match[1] === "" ? undefined : match[1];
    }
    return response;
  }

  /** Calls the handler and parses the JSON body as `T` (the shape the test expects; assertions check it). */
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- T names the expected JSON shape of each endpoint
  async json<T = unknown>(handler: Handler, url: string, options: CallOptions = {}): Promise<{ status: number; body: T }> {
    const response = await this.call(handler, url, options);
    return { status: response.status, body: JSON.parse(await response.text()) as T };
  }
}

// JSON shapes read by the assertions (Minor_Units arrive as strings).
interface AmountJson {
  readonly money: { readonly minorUnits: string };
  readonly decimal: string;
}
interface PageJson<Row> {
  readonly page: { readonly rows: readonly Row[]; readonly pageSize: number };
}
interface DemoJson {
  readonly runId: string;
  readonly runVersion: number;
  readonly created: boolean;
  readonly bankImportId: string;
  readonly dashboard: { readonly currencies: readonly unknown[] };
}
interface RunsJson {
  readonly latestRunId: string | null;
  readonly runs: readonly { readonly runVersion: number }[];
}
interface MatchRowJson {
  readonly matchId: string;
  readonly allowedDecisions: readonly string[];
}
interface MatchDetailJson {
  readonly status: string;
  readonly decisions: readonly { readonly kind: string }[];
}
interface IssueJson {
  readonly path: string;
  readonly code: string;
}
interface ErrorJson {
  readonly error: { readonly code: string; readonly issues: readonly IssueJson[] };
}
interface DefaultsJson {
  readonly ruleConfig: { readonly feeMaxAmount: Readonly<Record<string, string>> } & Readonly<Record<string, unknown>>;
  readonly importProfiles: { readonly bank: { readonly layout: string } };
}
interface ImportJson {
  readonly importId: string;
  readonly importResult: {
    readonly totalRows: number;
    readonly acceptedRows: number;
    readonly rejectedRows: number;
    readonly movements: readonly { readonly signedAmount: { readonly minorUnits: unknown } }[];
  };
}

function key(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function csvForm(fields: Record<string, string>, file?: { bytes: Uint8Array<ArrayBuffer>; name?: string; type?: string }): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (file !== undefined) form.append("file", new File([file.bytes], file.name ?? "upload.csv", { type: file.type ?? "text/csv" }));
  return form;
}

async function startDemo(client: Client): Promise<DemoJson> {
  const demoResponse = await client.json<DemoJson>(demo.POST, "/api/demo", { method: "POST" });
  expect(demoResponse.status).toBe(201);
  return demoResponse.body;
}

describe("instant demo through the route handlers", () => {
  it("runs demo → dashboard → movements → match detail → decisions → explanation → export", async () => {
    const client = new Client();
    const started = await startDemo(client);
    const { runId } = started;
    expect(client.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.runVersion).toBe(0);

    // A second click replays the same run (no new imports or runs).
    const again = await client.json<DemoJson>(demo.POST, "/api/demo", { method: "POST" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ runId, created: false, bankImportId: started.bankImportId });
    expect(again.body.dashboard.currencies.length).toBeGreaterThan(0);

    const listed = await client.json<RunsJson>(runs.GET, "/api/runs");
    expect(listed.body.latestRunId).toBe(runId);
    expect(listed.body.runs).toHaveLength(1);

    // Full run contract: Minor_Units travel as base-10 strings and validate again.
    const runResponse = await client.call(runById.GET, `/api/runs/${runId}`, { params: { runId } });
    expect(runResponse.status).toBe(200);
    const runText = await runResponse.text();
    expect(parseContractJson(ReconciliationRunSchema, runText).ok).toBe(true);
    expect(runText).toMatch(/"minorUnits":"-?\d+"/);

    const dashboard = await client.json<{ currencies: readonly { bankTotal: AmountJson }[] }>(runDashboard.GET, `/api/runs/${runId}/dashboard`, { params: { runId } });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.currencies[0]?.bankTotal.decimal).toMatch(/^\d+\.\d{2}$/);
    expect(typeof dashboard.body.currencies[0]?.bankTotal.money.minorUnits).toBe("string");

    const movements = await client.json<PageJson<{ status: string }>>(runMovements.GET, `/api/runs/${runId}/movements?statuses=Pending_Review,Unmatched&sortBy=amount&sortDirection=desc&page=1&search=`, {
      params: { runId },
    });
    expect(movements.status).toBe(200);
    expect(movements.body.page.pageSize).toBe(50);
    expect(movements.body.page.rows.length).toBeGreaterThan(0);
    expect(movements.body.page.rows.every((row) => ["Pending_Review", "Unmatched"].includes(row.status))).toBe(true);

    const pending = await client.json<{ reversalHistory: unknown[] }>(runPending.GET, `/api/runs/${runId}/pending?source=bank`, { params: { runId } });
    expect(pending.status).toBe(200);
    expect(pending.body.reversalHistory).toEqual([]);

    const r4 = await client.json<PageJson<MatchRowJson>>(runMatches.GET, `/api/runs/${runId}/matches?ruleIds=R4_AMOUNT_DIFFERENCE&statuses=Pending_Review`, { params: { runId } });
    expect(r4.status).toBe(200);
    const [first, second] = r4.body.page.rows;
    if (first === undefined || second === undefined) throw new Error("the demo has at least 3 R4 matches");
    expect(first.allowedDecisions).toContain("approve");

    const matchParams = { runId, matchId: first.matchId };
    const detail = await client.json(runMatch.GET, `/api/runs/${runId}/matches/${first.matchId}`, { params: matchParams });
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ matchId: first.matchId, ruleId: "R4_AMOUNT_DIFFERENCE", status: "Pending_Review", decisions: [] });

    // Approve, replay, key conflict, stale version, unsupported kind, empty reason.
    const decide = (json: unknown) => client.json<{ transitions: unknown[] } & ErrorJson>(runDecisions.POST, `/api/runs/${runId}/decisions`, { params: { runId }, json });
    const approve = { kind: "approve", matchId: first.matchId, reason: "Difference confirmed with the bank", expectedRunVersion: 0, idempotencyKey: key(1) };
    const approved = await decide(approve);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ runId, runVersion: 1, replayed: false, decision: { kind: "approve", matchId: first.matchId, expectedRunVersion: 0 } });
    expect(approved.body.transitions).toContainEqual(expect.objectContaining({ matchId: first.matchId, from: "Pending_Review", to: "Manually_Reconciled" }));
    expect((await decide(approve)).body).toMatchObject({ runVersion: 1, replayed: true });
    expect(await decide({ ...approve, reason: "Another reason" })).toMatchObject({ status: 409, body: { error: { code: "IDEMPOTENCY_KEY_CONFLICT" } } });
    expect(await decide({ ...approve, matchId: second.matchId, idempotencyKey: key(2) })).toMatchObject({ status: 409, body: { error: { code: "VERSION_CONFLICT" } } });
    const pair = await decide({ ...approve, kind: "pair", idempotencyKey: key(3) });
    expect(pair.status).toBe(400);
    expect(pair.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.kind", code: "DECISION_KIND_UNSUPPORTED" }));
    expect(await decide({ ...approve, reason: "   ", expectedRunVersion: 1, idempotencyKey: key(4) })).toMatchObject({ status: 400, body: { error: { code: "REASON_INVALID" } } });

    const rejected = await decide({ kind: "reject", matchId: second.matchId, reason: "Not the same payment", expectedRunVersion: 1, idempotencyKey: key(5) });
    expect(rejected).toMatchObject({ status: 200, body: { runVersion: 2 } });
    const reversed = await decide({ kind: "reverse", matchId: first.matchId, reason: "Approved by mistake", expectedRunVersion: 2, idempotencyKey: key(6) });
    expect(reversed).toMatchObject({ status: 200, body: { runVersion: 3 } });
    expect(await decide({ kind: "approve", matchId: second.matchId, reason: "Retry", expectedRunVersion: 3, idempotencyKey: key(7) })).toMatchObject({
      status: 409,
      body: { error: { code: "INVALID_TRANSITION" } },
    });

    const history = await client.json<MatchDetailJson>(runMatch.GET, `/api/runs/${runId}/matches/${first.matchId}`, { params: matchParams });
    expect(history.body.status).toBe("Reversed");
    expect(history.body.decisions.map((decision) => decision.kind)).toEqual(["approve", "reverse"]);
    expect((await client.json<{ reversalHistory: unknown[] }>(runPending.GET, `/api/runs/${runId}/pending`, { params: { runId } })).body.reversalHistory).toHaveLength(1);

    // Explanation: deterministic, read-only (Run_Version unchanged).
    const anomalies = await client.json<PageJson<{ anomalyId: string }>>(runAnomalies.GET, `/api/runs/${runId}/anomalies?types=Amount_Difference`, { params: { runId } });
    expect(anomalies.status).toBe(200);
    const anomalyId = anomalies.body.page.rows[0]?.anomalyId ?? "";
    const explained = await client.json<{ fallbackReason?: string }>(runExplanations.POST, `/api/runs/${runId}/explanations`, { params: { runId }, json: { anomalyId } });
    expect(explained.status).toBe(200);
    expect(explained.body).toMatchObject({ runId, runVersion: 3, anomalyId, source: "Deterministic", explanation: { source: "Deterministic", anomalyType: "Amount_Difference" } });
    expect(explained.body.fallbackReason).toBeUndefined();
    expect((await client.json<RunsJson>(runs.GET, "/api/runs")).body.runs[0]?.runVersion).toBe(3);

    // Export: attachment named from the Run ID and the fixed suffix only.
    const csv = await client.call(runExport.GET, `/api/runs/${runId}/export?format=csv`, { params: { runId } });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toBe(`attachment; filename="${runId}-reconciliation.csv"`);
    expect(csv.headers.get("cache-control")).toBe("no-store");
    const csvText = await csv.text();
    expect(csvText.split("\n")[0]).toMatch(/^source,movement_id,/);
    const json = await client.call(runExport.GET, `/api/runs/${runId}/export?format=json`, { params: { runId } });
    expect(json.headers.get("content-disposition")).toBe(`attachment; filename="${runId}-reconciliation.json"`);
    const exported = parseContractJson(RunExportSchema, await json.text());
    expect(exported.ok && exported.value.manualDecisions.map((decision) => decision.kind)).toEqual(["approve", "reject", "reverse"]);
    expect(await client.json(runExport.GET, `/api/runs/${runId}/export?format=xlsx`, { params: { runId } })).toMatchObject({
      status: 400,
      body: { error: { code: "VALIDATION_FAILED", issues: [{ path: "query.format", code: "EXPORT_FORMAT_INVALID" }] } },
    });
  });
});

describe("validation errors (Requirement 17.2)", () => {
  it("answers 400 with codes and field paths for body, query and path, without stack traces", async () => {
    const client = new Client();
    const { runId } = await startDemo(client);

    const badBody = await client.json<ErrorJson>(runs.POST, "/api/runs", { json: { bankImportId: "", ledgerImportId: "ok-id", idempotencyKey: "not-a-uuid", extra: 1 } });
    expect(badBody.status).toBe(400);
    expect(badBody.body.error.code).toBe("VALIDATION_FAILED");
    const paths = badBody.body.error.issues.map((issue) => `${issue.path}:${issue.code}`);
    expect(paths).toEqual(expect.arrayContaining(["body.bankImportId:IMPORT_ID_INVALID", "body.idempotencyKey:IDEMPOTENCY_KEY_INVALID", "body:UNRECOGNIZED_KEY"]));
    expect(JSON.stringify(badBody.body)).not.toMatch(/at \w+ \(|\.ts:\d+/);

    const { body: defaults } = await client.json<DefaultsJson>(configDefaults.GET, "/api/config/defaults");
    const badConfig = await client.json<ErrorJson>(runs.POST, "/api/runs", {
      json: {
        bankImportId: "a",
        ledgerImportId: "b",
        idempotencyKey: key(1),
        ruleConfig: { ...defaults.ruleConfig, dateToleranceDays: 99, feeMaxAmount: { ...defaults.ruleConfig.feeMaxAmount, XYZ: "1" } },
      },
    });
    expect(badConfig.status).toBe(400);
    expect(badConfig.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.ruleConfig.dateToleranceDays", code: "VALUE_OUT_OF_RANGE" }));
    const unsupported = await client.json<ErrorJson>(runs.POST, "/api/runs", {
      json: { bankImportId: "a", ledgerImportId: "b", idempotencyKey: key(1), ruleConfig: { ...defaults.ruleConfig, feeMaxAmount: { XYZ: "1" } } },
    });
    expect(unsupported.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.ruleConfig.feeMaxAmount.XYZ", code: "CURRENCY_UNSUPPORTED" }));
    const numberAmount = await client.json<ErrorJson>(runs.POST, "/api/runs", {
      json: { bankImportId: "a", ledgerImportId: "b", idempotencyKey: key(1), ruleConfig: { ...defaults.ruleConfig, feeMaxAmount: { COP: 1 } } },
    });
    expect(numberAmount.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.ruleConfig.feeMaxAmount.COP", code: "MINOR_UNITS_NOT_STRING" }));

    const badPage = await client.json<ErrorJson>(runMovements.GET, `/api/runs/${runId}/movements?page=0&color=red`, { params: { runId } });
    expect(badPage.status).toBe(400);
    expect(badPage.body.error.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "query", code: "UNRECOGNIZED_KEY" }), expect.objectContaining({ path: "query.page", code: "PAGE_INVALID" })]),
    );
    const badPath = await client.json(runDashboard.GET, "/api/runs/bad id/dashboard", { params: { runId: "bad id" } });
    expect(badPath).toMatchObject({ status: 400, body: { error: { issues: [{ path: "path.runId", code: "RUN_ID_INVALID" }] } } });

    const notJson = await client.json(runs.POST, "/api/runs", { body: "bankImportId=a", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(notJson).toMatchObject({ status: 415, body: { error: { code: "UNSUPPORTED_MEDIA_TYPE" } } });
    const brokenJson = await client.json(runs.POST, "/api/runs", { body: "{", headers: { "content-type": "application/json" } });
    expect(brokenJson).toMatchObject({ status: 400, body: { error: { code: "BODY_INVALID" } } });
  });
});

describe("session isolation at the HTTP boundary (Requirements 14.3, 9.7)", () => {
  it("answers the same 404 for another session's run, match and import as for a missing one", async () => {
    const alice = new Client();
    const { runId, bankImportId } = await startDemo(alice);
    const matches = await alice.json<PageJson<MatchRowJson>>(runMatches.GET, `/api/runs/${runId}/matches`, { params: { runId } });
    const matchId = matches.body.page.rows[0]?.matchId ?? "";

    const bob = new Client();
    const missing = await bob.json(runById.GET, "/api/runs/missing-run", { params: { runId: "missing-run" } });
    expect(missing).toEqual({ status: 404, body: { error: { code: "NOT_FOUND", message: "The requested resource was not found." } } });

    const foreign = [
      await bob.json(runById.GET, `/api/runs/${runId}`, { params: { runId } }),
      await bob.json(runDashboard.GET, `/api/runs/${runId}/dashboard`, { params: { runId } }),
      await bob.json(runMatch.GET, `/api/runs/${runId}/matches/${matchId}`, { params: { runId, matchId } }),
      await bob.json(runExport.GET, `/api/runs/${runId}/export?format=json`, { params: { runId } }),
      await bob.json(runDecisions.POST, `/api/runs/${runId}/decisions`, {
        params: { runId },
        json: { kind: "approve", matchId, reason: "Not mine", expectedRunVersion: 0, idempotencyKey: key(9) },
      }),
      await bob.json(importById.GET, `/api/imports/${bankImportId}`, { params: { importId: bankImportId } }),
    ];
    for (const response of foreign) expect(response).toEqual(missing);
    // Alice still sees her own resources, unchanged.
    expect((await alice.json<MatchDetailJson>(runMatch.GET, `/api/runs/${runId}/matches/${matchId}`, { params: { runId, matchId } })).body.decisions).toEqual([]);
    expect((await alice.json(importById.GET, `/api/imports/${bankImportId}`, { params: { importId: bankImportId } })).status).toBe(200);
    // Unknown match in her own run: the same uniform 404.
    expect(await alice.json(runMatch.GET, `/api/runs/${runId}/matches/no-such-match`, { params: { runId, matchId: "no-such-match" } })).toEqual(missing);
    expect(await alice.json(catchAll.GET, "/api/nothing-here", { params: { path: ["nothing-here"] } })).toEqual(missing);
  });
});

describe("multipart imports (Requirements 5.2, 5.11, 17.3, 17.7)", () => {
  it("proposes a profile, imports both sample files, deduplicates a re-import and creates a run", async () => {
    const client = new Client();
    const proposal = await client.json<{ header: string[]; profile: unknown }>(importPropose.POST, "/api/imports/propose", { body: csvForm({ source: "ledger" }, { bytes: ledgerCsv }) });
    expect(proposal.status).toBe(200);
    expect(proposal.body).toMatchObject({ source: "ledger", delimiter: ",", profile: { source: "ledger", layout: "Debit_Credit_Columns" } });
    expect(proposal.body.header).toContain("Debit");
    const semicolon = new TextEncoder().encode("Fecha;Valor;Referencia\n2026-01-08;10.00;A-1\n");
    const detected = await client.json(importPropose.POST, "/api/imports/propose", { body: csvForm({ source: "bank" }, { bytes: semicolon }) });
    expect(detected.body).toMatchObject({ delimiter: ";", header: ["Fecha", "Valor", "Referencia"], dataRowCount: 1 });

    const bank = await client.json<ImportJson>(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }, { bytes: bankCsv, type: "" }) });
    expect(bank.status).toBe(201);
    expect(bank.body.importResult.totalRows).toBe(bank.body.importResult.acceptedRows + bank.body.importResult.rejectedRows);
    const ledger = await client.json<ImportJson>(imports.POST, "/api/imports", {
      body: csvForm({ source: "ledger", profile: JSON.stringify(proposal.body.profile), accountScopeId: "DEMO-ACC-001" }, { bytes: ledgerCsv, type: "application/vnd.ms-excel" }),
    });
    expect(ledger.status).toBe(201);
    const reimport = await client.json(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }, { bytes: bankCsv }) });
    expect(reimport).toMatchObject({ status: 200, body: { importId: bank.body.importId, created: false } });

    const fetched = await client.json<ImportJson>(importById.GET, `/api/imports/${bank.body.importId}`, { params: { importId: bank.body.importId } });
    expect(fetched.body).toMatchObject({ importId: bank.body.importId, importResult: { profile: { source: "bank" } } });
    expect(typeof fetched.body.importResult.movements[0]?.signedAmount.minorUnits).toBe("string");

    const createBody = { bankImportId: bank.body.importId, ledgerImportId: ledger.body.importId, idempotencyKey: key(1) };
    const created = await client.json<{ runId: string }>(runs.POST, "/api/runs", { json: createBody });
    expect(created).toMatchObject({ status: 201, body: { created: true, runVersion: 0, accountScopeId: "DEMO-ACC-001" } });
    expect(await client.json(runs.POST, "/api/runs", { json: createBody })).toMatchObject({ status: 200, body: { runId: created.body.runId, created: false } });
    const swapped = await client.json(runs.POST, "/api/runs", { json: { ...createBody, bankImportId: ledger.body.importId, ledgerImportId: bank.body.importId, idempotencyKey: key(2) } });
    expect(swapped).toMatchObject({ status: 400, body: { error: { code: "IMPORT_SOURCE_MISMATCH" } } });
  });

  it("rejects bad uploads: unknown fields, missing file, wrong type, bad profile, file-level errors and oversize bodies", async () => {
    const client = new Client();
    const unknown = await client.json<ErrorJson>(imports.POST, "/api/imports", { body: csvForm({ source: "bank", path: "/etc/passwd" }, { bytes: bankCsv }) });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.path", code: "UNRECOGNIZED_KEY" }));
    const noFile = await client.json<ErrorJson>(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }) });
    expect(noFile.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.file", code: "REQUIRED" }));
    const badSource = await client.json<ErrorJson>(imports.POST, "/api/imports", { body: csvForm({ source: "cash" }, { bytes: bankCsv }) });
    expect(badSource.body.error.issues).toContainEqual(expect.objectContaining({ path: "body.source" }));
    expect(await client.json(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }, { bytes: bankCsv, type: "image/png" }) })).toMatchObject({
      status: 415,
      body: { error: { code: "UNSUPPORTED_MEDIA_TYPE" } },
    });
    const badProfile = await client.json<ErrorJson>(imports.POST, "/api/imports", { body: csvForm({ source: "bank", profile: "{" }, { bytes: bankCsv }) });
    expect(badProfile.body.error.issues).toEqual([expect.objectContaining({ path: "body.profile", code: "JSON_INVALID" })]);
    const empty = await client.json(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }, { bytes: new Uint8Array(0) }) });
    expect(empty).toMatchObject({ status: 400, body: { error: { code: "EMPTY_FILE" } } });
    expect(await client.json(imports.POST, "/api/imports", { json: { source: "bank" } })).toMatchObject({ status: 415 });

    // Streamed body over 2 MB + 64 KB: the bounded reader answers 413.
    // (Serialized first: a Request built from FormData streams it lazily, and undici then
    // reports the cancelled stream as an unhandled rejection; a real upload is a byte stream.)
    const hugeForm = new Response(csvForm({ source: "bank" }, { bytes: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1024).fill(0x41) }));
    const hugeType = hugeForm.headers.get("content-type") ?? "";
    const oversize = await client.json(imports.POST, "/api/imports", {
      body: new Uint8Array(await hugeForm.arrayBuffer()),
      headers: { "content-type": hugeType },
    });
    expect(oversize).toMatchObject({ status: 413, body: { error: { code: "PAYLOAD_TOO_LARGE" } } });
    // Declared Content-Length over the limit: rejected before reading.
    const declared = await client.json(imports.POST, "/api/imports", {
      body: "x",
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_REQUEST_BODY_BYTES + 1) },
    });
    expect(declared).toMatchObject({ status: 413, body: { error: { code: "PAYLOAD_TOO_LARGE" } } });
  });
});

describe("session deletion and configuration (Requirements 14.6, 11.8)", () => {
  it("deletes the session data, clears the cookie, and the next request starts a fresh session", async () => {
    const client = new Client();
    await startDemo(client);
    const oldSession = client.sessionId;
    const deleted = await client.call(sessionDelete.POST, "/api/session/delete", { method: "POST" });
    expect(deleted.status).toBe(204);
    expect(deleted.headers.getSetCookie()).toEqual([`${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`]);
    expect(client.sessionId).toBeUndefined();

    // Even a client that kept the old cookie gets a new, empty session.
    client.sessionId = oldSession;
    const after = await client.call(runs.GET, "/api/runs");
    expect(JSON.parse(await after.text())).toEqual({ runs: [], latestRunId: null });
    expect(client.sessionId).not.toBe(oldSession);
  });

  it("returns the defaults the configuration and import screens need", async () => {
    const { status, body } = await new Client().json<DefaultsJson & { aiMode: string; currencies: unknown[]; limits: unknown }>(configDefaults.GET, "/api/config/defaults");
    expect(status).toBe(200);
    expect(body.aiMode).toBe("deterministic");
    expect(body.currencies).toContainEqual({ code: "KWD", scale: 3 });
    expect(body.ruleConfig).toMatchObject({ dateToleranceDays: 3, maxCandidatesPerMovement: 20, amountDifferenceLimit: { COP: "500000" } });
    expect(body.importProfiles.bank.layout).toBe("Signed_Column");
    expect(body.limits).toMatchObject({ pageSize: 50, maxReasonLength: 500, maxFileBytes: 2 * 1024 * 1024 });
  });
});
