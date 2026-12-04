import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as catchAll from "../src/app/api/[...path]/route";
import * as configDefaults from "../src/app/api/config/defaults/route";
import * as configValidate from "../src/app/api/config/validate/route";
import * as demo from "../src/app/api/demo/route";
import * as importPropose from "../src/app/api/imports/propose/route";
import * as imports from "../src/app/api/imports/route";
import * as runAnomalies from "../src/app/api/runs/[runId]/anomalies/route";
import * as runDecisions from "../src/app/api/runs/[runId]/decisions/route";
import * as runExplanations from "../src/app/api/runs/[runId]/explanations/route";
import * as runExport from "../src/app/api/runs/[runId]/export/route";
import * as runMatches from "../src/app/api/runs/[runId]/matches/route";
import * as runById from "../src/app/api/runs/[runId]/route";
import * as runs from "../src/app/api/runs/route";
import * as sessionDelete from "../src/app/api/session/delete/route";
import { MAX_REQUEST_BODY_BYTES, SESSION_COOKIE_NAME } from "../src/server/http/constants";
import { installTestContainer, type InstalledContainer } from "../src/server/http/test-support";
import { ApiClient, csvForm, idempotencyKey, type RouteHandler } from "./support/api-client";
/*
 * FB-SEC-01: session exhaustion, anonymous access, CSRF and upload limits
 * through the exported route handlers (Requirements 14.1, 14.3, 14.9, 17.3).
 *
 * Sessions are created lazily: only POST /api/demo and POST /api/imports
 * create one. Every other request without a live session runs anonymously and
 * must neither store anything nor see another session's data.
 */
const SAMPLES = new URL("../public/samples/", import.meta.url);
const bankCsv = new Uint8Array(readFileSync(new URL("bank.csv", SAMPLES)));
let installed: InstalledContainer;
beforeEach(() => {
  installed = installTestContainer({ maxActiveSessions: 2 });
});
afterEach(() => {
  installed.restore();
});
function usage() {
  return installed.container.persistence.usage();
}
async function startDemo(client: ApiClient): Promise<{ runId: string; matchId: string; anomalyId: string }> {
  const started = await client.call(demo.POST, "/api/demo", { method: "POST" });
  expect(started.status).toBe(201);
  const { runId } = JSON.parse(await started.text()) as { runId: string };
  const matches = await client.call(runMatches.GET, `/api/runs/${runId}/matches`, { params: { runId } });
  const matchId = (JSON.parse(await matches.text()) as { page: { rows: { matchId: string }[] } }).page.rows[0]?.matchId;
  const anomalies = await client.call(runAnomalies.GET, `/api/runs/${runId}/anomalies`, { params: { runId } });
  const anomalyId = (JSON.parse(await anomalies.text()) as { page: { rows: { anomalyId: string }[] } }).page.rows[0]?.anomalyId;
  if (matchId === undefined || anomalyId === undefined) throw new Error("the demo run has matches and anomalies");
  return { runId, matchId, anomalyId };
}
describe("lazy Demo_Session creation", () => {
  it("anonymous requests to every non-creating endpoint store nothing, set no session and see no foreign data", async () => {
    const owner = new ApiClient();
    const { runId, matchId, anomalyId } = await startDemo(owner);
    const before = usage();
    expect(before.activeSessions).toBe(1);
    const anonymous = new ApiClient();
    const run = { runId };
    const calls: readonly (readonly [RouteHandler, string, Parameters<ApiClient["call"]>[2]])[] = [
      [configDefaults.GET, "/api/config/defaults", {}],
      [runs.GET, "/api/runs", {}],
      [runById.GET, `/api/runs/${runId}`, { params: run }],
      [runExport.GET, `/api/runs/${runId}/export?format=json`, { params: run }],
      [runs.POST, "/api/runs", { json: { bankImportId: "imp-x", ledgerImportId: "imp-y", idempotencyKey: idempotencyKey(1) } }],
      [
        runDecisions.POST,
        `/api/runs/${runId}/decisions`,
        { params: run, json: { kind: "approve", matchId, reason: "Anonymous attempt", expectedRunVersion: 0, idempotencyKey: idempotencyKey(2) } },
      ],
      [runExplanations.POST, `/api/runs/${runId}/explanations`, { params: run, json: { anomalyId } }],
      [importPropose.POST, "/api/imports/propose", { body: csvForm({ source: "bank" }, { bytes: bankCsv }) }],
      [configValidate.POST, "/api/config/validate", { json: {} }],
      [sessionDelete.POST, "/api/session/delete", { method: "POST" }],
      [catchAll.POST, "/api/anything", { method: "POST", params: { path: ["anything"] } }],
    ];
    const statuses: number[] = [];
    for (const [handler, url, options] of calls) {
      const response = await anonymous.call(handler, url, options);
      statuses.push(response.status);
      const sessionCookies = response.headers.getSetCookie().filter((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
      // At most the cookie-clearing header of "Delete my data"; never a new session.
      expect(sessionCookies.every((line) => line.startsWith(`${SESSION_COOKIE_NAME}=;`))).toBe(true);
      expect(anonymous.sessionId).toBeUndefined();
    }
    // Reads of the owner's run, decisions and explanations: the uniform 404 or empty lists.
    expect(statuses).toEqual([200, 200, 404, 404, 404, 404, 404, 200, 400, 204, 404]);
    expect(usage()).toEqual(before);
    // The owner's session and data are untouched.
    const ownerRun = await owner.call(runById.GET, `/api/runs/${runId}`, { params: run });
    expect(ownerRun.status).toBe(200);
    expect((JSON.parse(await ownerRun.text()) as { runVersion: number }).runVersion).toBe(0);
  });
  it("Regression FB-SEC-01: anonymous traffic cannot exhaust Max_Active_Sessions", async () => {
    // 280 anonymous requests: below the process-wide anonymous limit of 300 per minute.
    for (let index = 0; index < 140; index += 1) {
      const visitor = new ApiClient();
      expect((await visitor.call(runs.GET, "/api/runs")).status).toBe(200);
      expect((await visitor.call(configDefaults.GET, "/api/config/defaults")).status).toBe(200);
    }
    expect(usage().activeSessions).toBe(0);
    // Both slots are still available to users who store data.
    await startDemo(new ApiClient());
    await startDemo(new ApiClient());
    const third = await new ApiClient().call(demo.POST, "/api/demo", { method: "POST" });
    expect(third.status).toBe(503);
    expect(JSON.parse(await third.text())).toMatchObject({ error: { code: "CAPACITY_EXCEEDED" } });
  });
  it("creates the session on the first import and keeps it for the following requests", async () => {
    const client = new ApiClient();
    const created = await client.call(imports.POST, "/api/imports", { body: csvForm({ source: "bank" }, { bytes: bankCsv }) });
    expect(created.status).toBe(201);
    const cookie = created.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? "";
    expect(cookie).toMatch(/^fb_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=86400; HttpOnly; SameSite=Lax$/);
    const sessionId = client.sessionId;
    expect(sessionId).toBeDefined();
    const listed = await client.call(runs.GET, "/api/runs");
    expect(listed.status).toBe(200);
    expect(client.sessionId).toBe(sessionId);
    expect(usage().activeSessions).toBe(1);
  });
});
describe("CSRF and upload limits at the route level", () => {
  it("rejects a cross-site POST /api/demo with 403 before creating a session", async () => {
    const response = await new ApiClient().call(demo.POST, "/api/demo", {
      method: "POST",
      headers: { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
    });
    expect(response.status).toBe(403);
    expect(JSON.parse(await response.text())).toMatchObject({ error: { code: "CROSS_SITE_REQUEST_REJECTED" } });
    expect(usage().activeSessions).toBe(0);
  });
  it("rejects a cross-origin decision on a live session without changing the run", async () => {
    const owner = new ApiClient();
    const { runId, matchId } = await startDemo(owner);
    const forged = await owner.call(runDecisions.POST, `/api/runs/${runId}/decisions`, {
      params: { runId },
      headers: { origin: "http://localhost:8080" },
      json: { kind: "approve", matchId, reason: "Forged", expectedRunVersion: 0, idempotencyKey: idempotencyKey(9) },
    });
    expect(forged.status).toBe(403);
    const run = await owner.call(runById.GET, `/api/runs/${runId}`, { params: { runId } });
    expect((JSON.parse(await run.text()) as { runVersion: number }).runVersion).toBe(0);
  });
  it("answers 413 for an upload over 2 MB + 64 KB without creating a session", async () => {
    const response = await new ApiClient().call(imports.POST, "/api/imports", {
      method: "POST",
      body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1),
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_REQUEST_BODY_BYTES + 1) },
    });
    expect(response.status).toBe(413);
    expect(usage().activeSessions).toBe(0);
  });
});
