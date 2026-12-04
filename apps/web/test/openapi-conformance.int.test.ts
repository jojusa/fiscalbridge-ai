import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isCalendarDate, isUtcTimestamp } from "@fiscalbridge/financial-contracts";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as catchAll from "../src/app/api/[...path]/route";
import * as configDefaults from "../src/app/api/config/defaults/route";
import * as configValidate from "../src/app/api/config/validate/route";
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
import { API_OPERATIONS, buildOpenApiDocument, serializeOpenApiDocument } from "../src/server/api/openapi/document";
import { MAX_REQUEST_BODY_BYTES } from "../src/server/http/constants";
import { installTestContainer, type InstalledContainer } from "../src/server/http/test-support";
import { ApiClient, csvForm, idempotencyKey, type CallOptions, type RouteHandler } from "./support/api-client";

/*
 * OpenAPI conformance of the HTTP_API (task 12.7; Requirement 17.1).
 *
 * 1. `docs/openapi/openapi.json` equals the document generated from the route
 *    registry (`npm run openapi:gen` after any route schema change).
 * 2. The document is structurally valid OpenAPI 3.1, and every schema in it
 *    compiles as JSON Schema draft 2020-12 (Ajv, strict mode).
 * 3. The registry lists exactly the route handlers under `src/app/api/`.
 * 4. Real responses of every endpoint (success and representative errors),
 *    produced by the exported route handlers against a test container, match
 *    a documented status, media type and required headers, and their bodies
 *    validate against the document's schema for that response.
 */

const DOCUMENT_PATH = fileURLToPath(new URL("../../../docs/openapi/openapi.json", import.meta.url));
const API_DIRECTORY = fileURLToPath(new URL("../src/app/api/", import.meta.url));
const SAMPLES = new URL("../public/samples/", import.meta.url);
const bankCsv = readFileSync(new URL("bank.csv", SAMPLES));
const ledgerCsv = readFileSync(new URL("ledger.csv", SAMPLES));

// ---------------------------------------------------------------- the document

type JsonObject = Record<string, unknown>;

interface HeaderObject {
  readonly required?: boolean;
}
interface ResponseObject {
  readonly description?: unknown;
  readonly headers?: Readonly<Record<string, HeaderObject>>;
  readonly content?: Readonly<Record<string, { readonly schema?: unknown }>>;
}
interface ParameterObject {
  readonly name: string;
  readonly in: string;
  readonly required?: boolean;
  readonly schema?: unknown;
}
interface OperationObject {
  readonly operationId?: unknown;
  readonly parameters?: readonly ParameterObject[];
  readonly requestBody?: { readonly content?: Readonly<Record<string, { readonly schema?: unknown }>> };
  readonly responses?: Readonly<Record<string, ResponseObject>>;
}
interface OpenApiDocument {
  readonly openapi?: unknown;
  readonly jsonSchemaDialect?: unknown;
  readonly info?: { readonly title?: unknown; readonly version?: unknown; readonly license?: { readonly name?: unknown; readonly identifier?: unknown } };
  readonly paths?: Readonly<Record<string, Readonly<Record<string, OperationObject>>>>;
  readonly components?: { readonly schemas?: Readonly<Record<string, unknown>> };
}

const documentText = readFileSync(DOCUMENT_PATH, "utf8").replace(/\r\n/g, "\n");
const openApi = JSON.parse(documentText) as OpenApiDocument;
const paths = openApi.paths ?? {};

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

function operationKey(method: string, template: string): string {
  return `${method} ${template}`;
}

/** Every operation of the document by `method path`. */
const operations = new Map<string, { readonly template: string; readonly method: string; readonly operation: OperationObject }>();
for (const [template, item] of Object.entries(paths)) {
  for (const method of HTTP_METHODS) {
    const operation = item[method];
    if (operation !== undefined) operations.set(operationKey(method, template), { template, method, operation });
  }
}

// ---------------------------------------------------------------- JSON Schema validation

const DOCUMENT_ID = "https://fiscalbridge.invalid/openapi.json";

// strictRequired is off: Zod emits exhaustive enum-keyed records as `propertyNames` plus `required`
// without `properties`, which is valid JSON Schema that the lint-style check rejects.
const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true, allowUnionTypes: true });
// OpenAPI fields around the schemas: known keywords without validation meaning.
ajv.addVocabulary(["openapi", "jsonSchemaDialect", "info", "servers", "tags", "paths", "components", "security", "webhooks", "externalDocs"]);
ajv.addFormat("uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
// The Contracts checks, so a value the document accepts is one the contracts accept.
ajv.addFormat("date", isCalendarDate);
ajv.addFormat("date-time", isUtcTimestamp);
ajv.addSchema({ ...(openApi as JsonObject), $id: DOCUMENT_ID });

function pointer(segments: readonly string[]): string {
  return segments.map((segment) => `/${encodeURIComponent(segment.replace(/~/g, "~0").replace(/\//g, "~1"))}`).join("");
}

const validators = new Map<string, ValidateFunction>();

/** Validator for the schema at `segments` inside the document (compiled once). */
function schemaAt(segments: readonly string[]): ValidateFunction {
  const location = pointer(segments);
  let validate = validators.get(location);
  if (validate === undefined) {
    validate = ajv.compile({ $ref: `${DOCUMENT_ID}#${location}` });
    validators.set(location, validate);
  }
  return validate;
}

function resolvePointer(reference: string): unknown {
  if (!reference.startsWith("#/")) return undefined;
  let node: unknown = openApi;
  for (const raw of reference.slice(2).split("/")) {
    const segment = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment)) return undefined;
    node = (node as JsonObject)[segment];
  }
  return node;
}

function collectRefs(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") found.push(value);
      else collectRefs(value, found);
    }
  }
  return found;
}

// ---------------------------------------------------------------- handlers and conformance

const HANDLERS: Readonly<Record<string, RouteHandler>> = {
  "post /api/demo": demo.POST,
  "post /api/imports": imports.POST,
  "post /api/imports/propose": importPropose.POST,
  "get /api/imports/{importId}": importById.GET,
  "get /api/runs": runs.GET,
  "post /api/runs": runs.POST,
  "get /api/runs/{runId}": runById.GET,
  "get /api/runs/{runId}/dashboard": runDashboard.GET,
  "get /api/runs/{runId}/movements": runMovements.GET,
  "get /api/runs/{runId}/pending": runPending.GET,
  "get /api/runs/{runId}/matches": runMatches.GET,
  "get /api/runs/{runId}/matches/{matchId}": runMatch.GET,
  "get /api/runs/{runId}/anomalies": runAnomalies.GET,
  "post /api/runs/{runId}/decisions": runDecisions.POST,
  "post /api/runs/{runId}/explanations": runExplanations.POST,
  "get /api/runs/{runId}/export": runExport.GET,
  "post /api/session/delete": sessionDelete.POST,
  "get /api/config/defaults": configDefaults.GET,
  "post /api/config/validate": configValidate.POST,
};

/** `operation status media-type` of every validated response, across the tests of this file. */
const covered = new Set<string>();

function mediaTypeOf(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/**
 * Asserts that `response` is a documented response of `key` and returns its
 * parsed body (JSON value, CSV text, or undefined when there is no content).
 */
async function conformant(key: string, response: Response): Promise<unknown> {
  const found = operations.get(key);
  if (found === undefined) throw new Error(`The document has no operation ${key}`);
  const status = String(response.status);
  const documented = found.operation.responses?.[status];
  if (documented === undefined) throw new Error(`${key} answered ${status}, which the document does not list`);
  for (const [name, header] of Object.entries(documented.headers ?? {})) {
    if (header.required === true) expect(response.headers.get(name), `${key} ${status} header ${name}`).not.toBeNull();
  }
  const text = await response.text();
  if (documented.content === undefined) {
    expect(text, `${key} ${status} has no documented body`).toBe("");
    covered.add(`${key} ${status}`);
    return undefined;
  }
  const mediaType = mediaTypeOf(response);
  expect(Object.keys(documented.content), `${key} ${status} media type`).toContain(mediaType);
  const body: unknown = mediaType === "application/json" ? JSON.parse(text) : text;
  const validate = schemaAt(["paths", found.template, found.method, "responses", status, "content", mediaType, "schema"]);
  if (!validate(body)) {
    throw new Error(`${key} ${status} (${mediaType}) does not conform to the OpenAPI document: ${ajv.errorsText(validate.errors, { separator: "; " })}`);
  }
  covered.add(`${key} ${status} ${mediaType}`);
  return body;
}

interface Call {
  readonly status: number;
  /** Validated against the document; the tests read a few fields from it. */
  readonly body: unknown;
}

let installed: InstalledContainer;

/** Calls the route handler of `key` and checks the response against the document. */
async function api(client: ApiClient, key: string, url: string, options: CallOptions = {}): Promise<Call> {
  const handler = HANDLERS[key];
  if (handler === undefined) throw new Error(`No handler for ${key}`);
  const response = await client.call(handler, url, options);
  const status = response.status;
  return { status, body: await conformant(key, response) };
}

afterEach(() => {
  installed.restore();
});

// ---------------------------------------------------------------- tests

describe("OpenAPI document (Requirement 17.1)", () => {
  beforeEach(() => {
    installed = installTestContainer();
  });

  it("is up to date with the route registry (run `npm run openapi:gen` after a change)", () => {
    expect(documentText).toBe(serializeOpenApiDocument(buildOpenApiDocument()));
  });

  it("is a structurally valid OpenAPI 3.1 document whose schemas compile as JSON Schema 2020-12", () => {
    expect(openApi.openapi).toBe("3.1.0");
    expect(openApi.jsonSchemaDialect).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(typeof openApi.info?.title).toBe("string");
    expect(typeof openApi.info?.version).toBe("string");
    expect(openApi.info?.license).toMatchObject({ name: expect.any(String) as unknown, identifier: "Apache-2.0" });

    const operationIds = new Set<string>();
    for (const [key, { template, method, operation }] of operations) {
      expect(template, key).toMatch(/^\/api\//);
      expect(typeof operation.operationId, key).toBe("string");
      const operationId = String(operation.operationId);
      expect(operationIds.has(operationId), `duplicate operationId ${operationId}`).toBe(false);
      operationIds.add(operationId);

      // Path template variables and path parameters match one to one.
      const variables = [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort();
      const pathParams = (operation.parameters ?? []).filter((parameter) => parameter.in === "path");
      expect(pathParams.map((parameter) => parameter.name).sort(), key).toEqual(variables);
      for (const parameter of pathParams) expect(parameter.required, `${key} ${parameter.name}`).toBe(true);
      (operation.parameters ?? []).forEach((parameter, index) => {
        expect(["path", "query"], key).toContain(parameter.in);
        schemaAt(["paths", template, method, "parameters", String(index), "schema"]);
      });
      for (const mediaType of Object.keys(operation.requestBody?.content ?? {})) {
        schemaAt(["paths", template, method, "requestBody", "content", mediaType, "schema"]);
      }

      const responses = Object.entries(operation.responses ?? {});
      expect(responses.length, key).toBeGreaterThan(0);
      for (const [status, response] of responses) {
        expect(status, key).toMatch(/^[1-5]\d\d$/);
        expect(typeof response.description, `${key} ${status}`).toBe("string");
      }
    }

    // Every reference resolves inside the document, and every component schema compiles (Ajv strict mode).
    for (const reference of collectRefs(openApi)) expect(resolvePointer(reference), reference).toBeDefined();
    const schemas = Object.keys(openApi.components?.schemas ?? {});
    expect(schemas.length).toBeGreaterThan(0);
    for (const name of schemas) expect(() => schemaAt(["components", "schemas", name]), name).not.toThrow();

    // Minor_Units are base-10 strings in the document, never JSON numbers (Requirement 4.2).
    const money = schemaAt(["components", "schemas", "Money"]);
    expect(money({ minorUnits: "900719925474099312", currency: "COP", scale: 2 })).toBe(true);
    expect(money({ minorUnits: 12, currency: "COP", scale: 2 })).toBe(false);
    expect(money({ minorUnits: "12", currency: "COP", scale: 2, extra: true })).toBe(false);
  });

  it("documents exactly the route handlers under src/app/api (the catch-all 404 aside)", () => {
    const routes: string[] = [];
    let catchAlls = 0;
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (entry.name !== "route.ts") continue;
        const segments = path.relative(API_DIRECTORY, directory).split(path.sep).filter((segment) => segment !== "");
        if (segments.some((segment) => segment.startsWith("[..."))) {
          catchAlls += 1;
          continue;
        }
        const template = `/api/${segments.map((segment) => segment.replace(/^\[(\w+)\]$/, "{$1}")).join("/")}`.replace(/\/$/, "");
        const source = readFileSync(full, "utf8");
        for (const match of source.matchAll(/^export const (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/gm)) {
          routes.push(operationKey((match[1] ?? "").toLowerCase(), template));
        }
      }
    };
    walk(API_DIRECTORY);

    const registry = API_OPERATIONS.map((operation) => operationKey(operation.method, operation.path)).sort();
    expect(catchAlls).toBe(1);
    expect(routes.sort()).toEqual(registry);
    expect([...operations.keys()].sort()).toEqual(registry);
    expect(Object.keys(HANDLERS).sort()).toEqual(registry);
  });
});

describe("responses of every endpoint conform to the document", () => {
  beforeEach(() => {
    installed = installTestContainer();
  });

  it("imports, runs, queries, decisions, explanations, export and deletion", async () => {
    const client = new ApiClient();
    const nextMinute = (): void => {
      // Refill the per-session rate-limit buckets (60/min, 5 explanations/min).
      installed.clock.advance({ minutes: 1 });
    };

    // Session and configuration.
    const defaults = await api(client, "get /api/config/defaults", "/api/config/defaults");
    expect(defaults.status).toBe(200);
    expect(await api(client, "get /api/runs", "/api/runs")).toMatchObject({ status: 200, body: { runs: [], latestRunId: null } });
    const draft = {
      version: "1",
      enabledRules: ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"],
      dateToleranceDays: "3",
      r3AutoAccept: false,
      maxCandidatesPerMovement: "20",
      feeKeywords: "fee, GMF",
      amountDifferenceLimit: { COP: "5000.00", JPY: "500" },
      amountDifferenceLimitBps: { USD: "" },
      feeMaxAmount: { KWD: "15.000" },
    };
    const validateDraft = (json: unknown) => api(client, "post /api/config/validate", "/api/config/validate", { json });
    expect((await validateDraft(draft)).status).toBe(200);
    expect((await validateDraft({ ...draft, dateToleranceDays: "99" })).status).toBe(400);
    expect((await api(client, "post /api/config/validate", "/api/config/validate", { body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);

    // Instant demo: new run, then the existing one.
    const started = await api(client, "post /api/demo", "/api/demo", { method: "POST" });
    expect(started.status).toBe(201);
    expect((await api(client, "post /api/demo", "/api/demo", { method: "POST" })).status).toBe(200);
    const { runId, bankImportId, ledgerImportId } = started.body as { runId: string; bankImportId: string; ledgerImportId: string };
    expect((await api(client, "get /api/runs", "/api/runs")).body).toMatchObject({ latestRunId: runId });

    // Profile proposal: success, validation error, unsupported file type.
    expect((await api(client, "post /api/imports/propose", "/api/imports/propose", { body: csvForm({ source: "ledger" }, { bytes: ledgerCsv }) })).status).toBe(200);
    expect((await api(client, "post /api/imports/propose", "/api/imports/propose", { body: csvForm({ source: "cash" }, { bytes: ledgerCsv }) })).status).toBe(400);
    expect((await api(client, "post /api/imports/propose", "/api/imports/propose", { body: csvForm({ source: "bank" }, { bytes: bankCsv, type: "image/png" }) })).status).toBe(415);

    // Imports: new (another Account_Scope_ID), re-import, file-level error, unknown field, oversize.
    const upload = (fields: Record<string, string>, bytes: Uint8Array<ArrayBuffer> = bankCsv) => api(client, "post /api/imports", "/api/imports", { body: csvForm(fields, { bytes }) });
    const otherScope = await upload({ source: "bank", accountScopeId: "DEMO-ACC-002" });
    expect(otherScope.status).toBe(201);
    expect((await upload({ source: "bank", accountScopeId: "DEMO-ACC-002" })).status).toBe(200);
    expect((await upload({ source: "bank" }, new Uint8Array(0))).body).toMatchObject({ error: { code: "EMPTY_FILE" } });
    expect((await upload({ source: "bank", path: "x" })).body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    const declared = await api(client, "post /api/imports", "/api/imports", {
      body: "x",
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_REQUEST_BODY_BYTES + 1) },
    });
    expect(declared.status).toBe(413);

    // Stored import: found, missing, malformed ID.
    expect((await api(client, "get /api/imports/{importId}", `/api/imports/${bankImportId}`, { params: { importId: bankImportId } })).status).toBe(200);
    expect((await api(client, "get /api/imports/{importId}", "/api/imports/missing", { params: { importId: "missing" } })).status).toBe(404);
    expect((await api(client, "get /api/imports/{importId}", "/api/imports/bad id", { params: { importId: "bad id" } })).status).toBe(400);
    nextMinute();

    // Run creation: new, replay, key conflict, scope mismatch, missing import, validation, media type.
    const createRun = (json: unknown) => api(client, "post /api/runs", "/api/runs", { json });
    const create = { bankImportId, ledgerImportId, idempotencyKey: idempotencyKey(1), ruleConfig: (defaults.body as { ruleConfig: unknown }).ruleConfig };
    const created = await createRun(create);
    expect(created.status).toBe(201);
    expect((await createRun(create)).status).toBe(200);
    const otherConfig = { ...(create.ruleConfig as Record<string, unknown>), dateToleranceDays: 5 };
    expect((await createRun({ ...create, ruleConfig: otherConfig })).body).toMatchObject({ error: { code: "IDEMPOTENCY_KEY_CONFLICT" } });
    const otherScopeId = (otherScope.body as { importId: string }).importId;
    expect((await createRun({ bankImportId: otherScopeId, ledgerImportId, idempotencyKey: idempotencyKey(2) })).body).toMatchObject({
      error: { code: "ACCOUNT_SCOPE_MISMATCH" },
    });
    expect((await createRun({ bankImportId: "missing", ledgerImportId, idempotencyKey: idempotencyKey(3) })).status).toBe(404);
    expect((await createRun({ bankImportId: "", ledgerImportId, idempotencyKey: "nope" })).status).toBe(400);
    expect((await api(client, "post /api/runs", "/api/runs", { body: "a=b", headers: { "content-type": "application/x-www-form-urlencoded" } })).status).toBe(415);

    // Run views.
    const runParams = { params: { runId } };
    expect((await api(client, "get /api/runs/{runId}", `/api/runs/${runId}`, runParams)).status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}", "/api/runs/missing", { params: { runId: "missing" } })).status).toBe(404);
    expect((await api(client, "get /api/runs/{runId}/dashboard", `/api/runs/${runId}/dashboard`, runParams)).status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}/dashboard", "/api/runs/bad id/dashboard", { params: { runId: "bad id" } })).status).toBe(400);
    for (const query of ["", "?statuses=Pending_Review,Unmatched&sortBy=amount&sortDirection=desc", "?source=ledger&currency=COP&amountMin=1&page=2", "?search=DEMO&anomalyTypes=Potential_Duplicate"]) {
      expect((await api(client, "get /api/runs/{runId}/movements", `/api/runs/${runId}/movements${query}`, runParams)).status).toBe(200);
    }
    expect((await api(client, "get /api/runs/{runId}/movements", `/api/runs/${runId}/movements?page=0&color=red`, runParams)).status).toBe(400);
    expect((await api(client, "get /api/runs/{runId}/pending", `/api/runs/${runId}/pending?direction=Outflow`, runParams)).status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}/pending", "/api/runs/missing/pending", { params: { runId: "missing" } })).status).toBe(404);
    const allMatches = await api(client, "get /api/runs/{runId}/matches", `/api/runs/${runId}/matches`, runParams);
    expect(allMatches.status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}/matches", `/api/runs/${runId}/matches?page=0`, runParams)).status).toBe(400);
    const r4 = await api(client, "get /api/runs/{runId}/matches", `/api/runs/${runId}/matches?ruleIds=R4_AMOUNT_DIFFERENCE&statuses=Pending_Review`, runParams);
    const [first, second] = (r4.body as { page: { rows: { matchId: string }[] } }).page.rows;
    if (first === undefined || second === undefined) throw new Error("the demo has at least 3 R4 matches");
    const matchUrl = (matchId: string) => [`/api/runs/${runId}/matches/${matchId}`, { params: { runId, matchId } }] as const;
    for (const row of (allMatches.body as { page: { rows: { matchId: string }[] } }).page.rows.slice(0, 10)) {
      expect((await api(client, "get /api/runs/{runId}/matches/{matchId}", ...matchUrl(row.matchId))).status).toBe(200);
    }
    expect((await api(client, "get /api/runs/{runId}/matches/{matchId}", ...matchUrl("no-such-match"))).status).toBe(404);
    const anomalies = await api(client, "get /api/runs/{runId}/anomalies", `/api/runs/${runId}/anomalies`, runParams);
    expect(anomalies.status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}/anomalies", `/api/runs/${runId}/anomalies?types=Nope`, runParams)).status).toBe(400);
    nextMinute();

    // Decisions: approve, replay, version conflict, reason, unknown match, reject, reverse, invalid transition.
    const decide = (json: Record<string, unknown>) => api(client, "post /api/runs/{runId}/decisions", `/api/runs/${runId}/decisions`, { ...runParams, json });
    const approve = { kind: "approve", matchId: first.matchId, reason: "Difference confirmed with the bank", expectedRunVersion: 0, idempotencyKey: idempotencyKey(10) };
    expect((await decide(approve)).status).toBe(200);
    expect((await decide(approve)).body).toMatchObject({ replayed: true });
    expect((await decide({ ...approve, matchId: second.matchId, idempotencyKey: idempotencyKey(11) })).body).toMatchObject({ error: { code: "VERSION_CONFLICT" } });
    expect((await decide({ ...approve, reason: " ", expectedRunVersion: 1, idempotencyKey: idempotencyKey(12) })).body).toMatchObject({ error: { code: "REASON_INVALID" } });
    expect((await decide({ ...approve, kind: "pair", idempotencyKey: idempotencyKey(13) })).status).toBe(400);
    expect((await decide({ ...approve, matchId: "no-such-match", expectedRunVersion: 1, idempotencyKey: idempotencyKey(14) })).status).toBe(404);
    expect((await decide({ kind: "reject", matchId: second.matchId, reason: "Not the same payment", expectedRunVersion: 1, idempotencyKey: idempotencyKey(15) })).status).toBe(200);
    expect((await decide({ kind: "reverse", matchId: first.matchId, reason: "Approved by mistake", expectedRunVersion: 2, idempotencyKey: idempotencyKey(16) })).status).toBe(200);
    expect((await decide({ kind: "approve", matchId: second.matchId, reason: "Retry", expectedRunVersion: 3, idempotencyKey: idempotencyKey(17) })).body).toMatchObject({
      error: { code: "INVALID_TRANSITION" },
    });
    const history = await api(client, "get /api/runs/{runId}/matches/{matchId}", ...matchUrl(first.matchId));
    expect(history.body).toMatchObject({ status: "Reversed" });
    expect((await api(client, "get /api/runs/{runId}/pending", `/api/runs/${runId}/pending`, runParams)).body).toMatchObject({
      reversalHistory: [expect.objectContaining({ matchId: first.matchId }) as unknown],
    });
    nextMinute();

    // Explanations: one per Anomaly_Type (5 per minute), unknown anomaly, then the explanation rate limit.
    const byType = new Map<string, string>();
    for (const row of (anomalies.body as { page: { rows: { anomalyId: string; type: string }[] } }).page.rows) {
      if (!byType.has(row.type)) byType.set(row.type, row.anomalyId);
    }
    const explain = (anomalyId: string) => api(client, "post /api/runs/{runId}/explanations", `/api/runs/${runId}/explanations`, { ...runParams, json: { anomalyId } });
    let used = 0;
    for (const anomalyId of byType.values()) {
      if (used === 5) {
        nextMinute();
        used = 0;
      }
      expect((await explain(anomalyId)).status).toBe(200);
      used += 1;
    }
    nextMinute();
    expect((await explain("no-such-anomaly")).status).toBe(404);
    expect((await api(client, "post /api/runs/{runId}/explanations", `/api/runs/${runId}/explanations`, { ...runParams, body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);
    const anyAnomaly = [...byType.values()][0] ?? "";
    for (let index = 0; index < 3; index += 1) await explain(anyAnomaly);
    const limited = await explain(anyAnomaly);
    expect(limited).toMatchObject({ status: 429, body: { error: { code: "RATE_LIMIT_EXCEEDED" } } });
    nextMinute();

    // Export: CSV, JSON, bad format, missing run.
    const exported = await api(client, "get /api/runs/{runId}/export", `/api/runs/${runId}/export?format=csv`, runParams);
    expect(exported.status).toBe(200);
    expect(typeof exported.body === "string" ? exported.body.split("\n")[0] : undefined).toMatch(/^source,movement_id,/);
    expect((await api(client, "get /api/runs/{runId}/export", `/api/runs/${runId}/export?format=json`, runParams)).status).toBe(200);
    expect((await api(client, "get /api/runs/{runId}/export", `/api/runs/${runId}/export?format=xlsx`, runParams)).status).toBe(400);
    expect((await api(client, "get /api/runs/{runId}/export", "/api/runs/missing/export", { params: { runId: "missing" } })).status).toBe(404);

    // Delete my data.
    expect((await api(client, "post /api/session/delete", "/api/session/delete", { method: "POST" })).status).toBe(204);

    // Every documented success response was produced at least once.
    for (const operation of API_OPERATIONS) {
      for (const status of Object.keys(operation.responses)) {
        const prefix = `${operationKey(operation.method, operation.path)} ${status}`;
        expect([...covered].some((entry) => entry === prefix || entry.startsWith(`${prefix} `)), prefix).toBe(true);
      }
    }
  });

  it("covers Simulated AI explanations and the general rate limit", async () => {
    installed.restore();
    installed = installTestContainer({ env: { AI_MODE: "simulated" } });
    const client = new ApiClient();
    const { body } = await api(client, "post /api/demo", "/api/demo", { method: "POST" });
    const { runId } = body as { runId: string };
    const listed = await api(client, "get /api/runs/{runId}/anomalies", `/api/runs/${runId}/anomalies`, { params: { runId } });
    const rows = (listed.body as { page: { rows: { anomalyId: string }[] } }).page.rows.slice(0, 5);
    for (const row of rows) {
      const explained = await api(client, "post /api/runs/{runId}/explanations", `/api/runs/${runId}/explanations`, { params: { runId }, json: { anomalyId: row.anomalyId } });
      expect(explained.body).toMatchObject({ source: "Simulated_AI" });
    }

    // The 61st request of a minute is 429 on any endpoint.
    let last: Call | undefined;
    for (let index = 0; index < 60; index += 1) last = await api(client, "get /api/runs", "/api/runs");
    expect(last).toMatchObject({ status: 429, body: { error: { code: "RATE_LIMIT_EXCEEDED" } } });
  });

  it("covers CAPACITY_EXCEEDED and the uniform catch-all 404", async () => {
    installed.restore();
    installed = installTestContainer({ maxActiveSessions: 1 });
    // Sessions are created only by the routes that store data (FB-SEC-01); reads run anonymously.
    const first = new ApiClient();
    expect((await api(first, "post /api/demo", "/api/demo", { method: "POST" })).status).toBe(201);
    const second = new ApiClient();
    expect((await api(second, "get /api/config/defaults", "/api/config/defaults")).status).toBe(200);
    expect(await api(second, "post /api/demo", "/api/demo", { method: "POST" })).toMatchObject({ status: 503, body: { error: { code: "CAPACITY_EXCEEDED" } } });

    // Paths without a route handler answer the uniform 404 with the documented error envelope.
    const response = await first.call(catchAll.GET, "/api/nothing-here", { params: { path: ["nothing-here"] } });
    expect(response.status).toBe(404);
    const envelope = schemaAt(["components", "schemas", "ErrorEnvelope"]);
    const notFound: unknown = JSON.parse(await response.text());
    expect(envelope(notFound), ajv.errorsText(envelope.errors)).toBe(true);
    expect(notFound).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
});
