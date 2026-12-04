import {
  AnomalySchema,
  CONTRACT_VERSION,
  CalendarDateSchema,
  ColumnMappingSchema,
  CurrencySummarySchema,
  EvidenceSchema,
  ExplanationSchema,
  ImportProfileSchema,
  ImportRecordSchema,
  ImportResultSchema,
  ManualDecisionSchema,
  MatchSchema,
  MoneyCodec,
  MovementSchema,
  ReconciliationResultSchema,
  ReconciliationRunSchema,
  RuleConfigSchema,
  RunExportSchema,
  UtcTimestampSchema,
} from "@fiscalbridge/financial-contracts";
import {
  AnomalyQuerySchema,
  MatchQuerySchema,
  MovementQuerySchema,
  PAGE_SIZE,
  PendingMovementQuerySchema,
} from "@fiscalbridge/reconciliation-application";
import { z } from "zod";
import { MAX_REQUEST_BODY_BYTES, SESSION_COOKIE_NAME } from "../../http/constants.ts";
import * as api from "./schemas.ts";

/*
 * OpenAPI 3.1 document of the HTTP_API (Requirement 17.1; design §9 "OpenAPI
 * generation").
 *
 * `API_OPERATIONS` is the registry of every route handler under
 * `src/app/api/**\/route.ts` (method, path, path/query/body schemas, success
 * and error responses). `buildOpenApiDocument()` turns it into the document
 * with Zod v4 `z.toJSONSchema` (target draft 2020-12, the dialect OpenAPI 3.1
 * uses natively, `io: "input"` so codecs show their JSON side: Minor_Units as
 * base-10 strings). `serializeOpenApiDocument()` sorts every object key and
 * ends with a newline, so the output is byte-stable.
 *
 * Consumers:
 *   - `scripts/openapi-gen.mjs` (root `npm run openapi:gen`) writes
 *     `docs/openapi/openapi.json`;
 *   - `test/openapi-conformance.int.test.ts` fails when that file is stale,
 *     when a route file has no registry entry (or the reverse), and when a
 *     real response does not conform to the document.
 *
 * Loadable by plain Node.js with type stripping: runtime imports are `zod`,
 * built workspace packages and relative `.ts` modules without other imports.
 */

// ---------------------------------------------------------------- components

/** Named component schemas; every request and response body references one of them. */
const COMPONENT_SCHEMAS = {
  // Contracts (JSON form).
  Money: MoneyCodec,
  Movement: MovementSchema,
  ImportProfile: ImportProfileSchema,
  ColumnMapping: ColumnMappingSchema,
  ImportResult: ImportResultSchema,
  ImportRecord: ImportRecordSchema,
  RuleConfig: RuleConfigSchema,
  Evidence: EvidenceSchema,
  Match: MatchSchema,
  Anomaly: AnomalySchema,
  CurrencySummary: CurrencySummarySchema,
  ReconciliationResult: ReconciliationResultSchema,
  ReconciliationRun: ReconciliationRunSchema,
  ManualDecision: ManualDecisionSchema,
  Explanation: ExplanationSchema,
  RunExport: RunExportSchema,
  // HTTP_API views and envelopes.
  ErrorEnvelope: api.ErrorEnvelopeSchema,
  AmountView: api.AmountViewSchema,
  RunHeader: api.RunHeaderSchema,
  RunList: api.RunListViewSchema,
  Dashboard: api.DashboardViewSchema,
  MovementRow: api.MovementRowSchema,
  MovementPage: api.MovementPageSchema,
  MovementTable: api.MovementTableViewSchema,
  PendingMovements: api.PendingMovementsViewSchema,
  MatchPage: api.MatchPageSchema,
  MatchTable: api.MatchTableViewSchema,
  MatchDetail: api.MatchDetailViewSchema,
  AnomalyPage: api.AnomalyPageSchema,
  AnomalyTable: api.AnomalyTableViewSchema,
  DemoResponse: api.DemoResponseSchema,
  ImportResponse: api.ImportResponseSchema,
  ImportProposal: api.ImportProposalSchema,
  RunCreated: api.RunCreatedSchema,
  DecisionResponse: api.DecisionResponseSchema,
  ExplanationResponse: api.ExplanationResponseSchema,
  ConfigDefaults: api.ConfigDefaultsSchema,
  RuleConfigDraft: api.RuleConfigDraftSchema,
  ConfigValidation: api.ConfigValidationSchema,
  CsvExport: api.CsvTextSchema,
  // Request bodies.
  CreateRunRequest: api.RunCreateBodyDocSchema,
  DecisionRequest: api.DecisionBodySchema,
  ExplanationRequest: api.ExplanationBodySchema,
  ImportUploadForm: api.ImportUploadFormSchema,
  ImportProposalForm: api.ImportProposalFormSchema,
} as const satisfies Readonly<Record<string, z.ZodType>>;

export type ComponentName = keyof typeof COMPONENT_SCHEMAS;

const HEADERS = {
  Location: { description: "URL of the created or replayed resource.", schema: { type: "string" } },
  RetryAfter: { description: "Seconds until the rate limit allows another request.", schema: { type: "integer", minimum: 1 } },
  SetSessionCookie: {
    description: `Sets the \`${SESSION_COOKIE_NAME}\` Demo_Session cookie (HttpOnly, SameSite=Lax, Secure in production) when a data-storing request (POST /api/demo, POST /api/imports) had no valid session; refreshes a live session's cookie; clears a stale cookie and the cookie after "Delete my data".`,
    schema: { type: "string" },
  },
  ContentDisposition: {
    description: "Attachment named from the Run ID and a fixed suffix only (Requirement 13.4).",
    schema: { type: "string", pattern: '^attachment; filename="[A-Za-z0-9_.-]+-reconciliation\\.(?:csv|json)"$' },
  },
} as const;

type HeaderName = keyof typeof HEADERS;

// ---------------------------------------------------------------- registry

export type HttpMethod = "get" | "post";
type SuccessStatus = 200 | 201 | 204;
type ErrorStatus = 400 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 503;

interface SuccessResponse {
  readonly description: string;
  /** Media type → component schema. Absent for 204. */
  readonly content?: Readonly<Record<string, ComponentName>>;
  readonly headers?: readonly HeaderName[];
  /** Headers always present on this response. */
  readonly requiredHeaders?: readonly HeaderName[];
}

export interface ApiOperation {
  readonly method: HttpMethod;
  /** OpenAPI path template, e.g. `/api/runs/{runId}`. */
  readonly path: string;
  readonly operationId: string;
  readonly tag: TagName;
  readonly summary: string;
  readonly description?: string;
  readonly pathParams?: z.ZodObject;
  readonly query?: z.ZodObject;
  readonly body?: { readonly mediaType: "application/json" | "multipart/form-data"; readonly schema: ComponentName; readonly description: string };
  readonly responses: Readonly<Partial<Record<SuccessStatus, SuccessResponse>>>;
  /** Operation-specific error codes per status, appended to the common ones. */
  readonly errors?: Readonly<Partial<Record<ErrorStatus, string>>>;
  /** Also limited to 5 Explanation requests per minute. */
  readonly explanationRateLimit?: boolean;
  /** Creates the Demo_Session when the request has none (the routes that store data). */
  readonly createsSession?: boolean;
}

const TAGS = {
  Demo: "Instant demo with the synthetic sample files.",
  Imports: "Bank and ledger CSV imports (processed in memory).",
  Runs: "Reconciliation_Runs and their read-only views.",
  Review: "Manual review: approve, reject, reverse, and read-only explanations.",
  Session: "Demo_Session data and configuration defaults.",
} as const;

type TagName = keyof typeof TAGS;


const NOT_FOUND_RUN = "NOT_FOUND: the run is missing or belongs to another Demo_Session (uniform body).";
/** Audited operations are rejected, before they change anything, when the Audit_Log has no room (Requirement 16.4). */
const AUDIT_FULL_SESSION = "SESSION_LIMIT_EXCEEDED: the Demo_Session already holds 2,000 audit records; nothing was changed. \"Delete my data\" starts a new session.";
const AUDIT_FULL_PROCESS = "CAPACITY_EXCEEDED: the process-wide audit limit is reached; nothing was changed.";
/** Every HTTP_API operation. The conformance test checks this list against the route files. */
export const API_OPERATIONS: readonly ApiOperation[] = [
  {
    method: "post",
    path: "/api/demo",
    operationId: "startInstantDemo",
    tag: "Demo",
    summary: "Import the sample files, reconcile them and return the dashboard",
    description:
      "Imports the committed synthetic sample CSVs with their default Import_Profiles and creates the run with the default Rule_Config. A repeated call returns the session's existing demo run (re-import deduplication and a derived Idempotency_Key).",
    responses: {
      201: { description: "New demo run.", content: { "application/json": "DemoResponse" }, requiredHeaders: ["Location"] },
      200: { description: "The session's existing demo run, as currently stored.", content: { "application/json": "DemoResponse" }, requiredHeaders: ["Location"] },
    },
    errors: { 429: "SESSION_LIMIT_EXCEEDED: the session already holds 20 imports or 20 runs, or 2,000 audit records." },
    createsSession: true,
  },
  {
    method: "post",
    path: "/api/imports",
    operationId: "importCsv",
    tag: "Imports",
    summary: "Import a bank or ledger CSV",
    body: {
      mediaType: "multipart/form-data",
      schema: "ImportUploadForm",
      description: "One `file` part plus the text fields, each at most once. Unknown fields are rejected.",
    },
    responses: {
      201: { description: "New Import_Result.", content: { "application/json": "ImportResponse" }, requiredHeaders: ["Location"] },
      200: {
        description: "The same file, profile and Account_Scope_ID were already imported in this session (Requirement 5.11): the existing Import_Result.",
        content: { "application/json": "ImportResponse" },
        requiredHeaders: ["Location"],
      },
    },
    errors: {
      400: "File-level import errors (FILE_TOO_LARGE, TOO_MANY_ROWS, INVALID_ENCODING, EMPTY_FILE, CSV_MALFORMED, HEADER_INVALID, MAPPING_INCOMPLETE, FORMAT_PROFILE_INVALID, IMPORT_PROFILE_INVALID, PROFILE_SOURCE_MISMATCH).",
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not multipart/form-data, or the file part type is not a CSV type.",
      429: "SESSION_LIMIT_EXCEEDED: the session already holds 20 imports or 2,000 audit records.",
      503: "CAPACITY_EXCEEDED also when storing the import would exceed Max_Stored_Movements or the process-wide audit limit.",
    },
    createsSession: true,
  },
  {
    method: "post",
    path: "/api/imports/propose",
    operationId: "proposeImportProfile",
    tag: "Imports",
    summary: "Propose an Import_Profile and Column_Mapping from the CSV header (nothing is stored)",
    body: { mediaType: "multipart/form-data", schema: "ImportProposalForm", description: "One `file` part plus the text fields, each at most once." },
    responses: { 200: { description: "Proposed profile and mapping.", content: { "application/json": "ImportProposal" } } },
    errors: {
      400: "File-level errors of the CSV reader (FILE_TOO_LARGE, TOO_MANY_ROWS, INVALID_ENCODING, EMPTY_FILE, CSV_MALFORMED, HEADER_INVALID).",
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not multipart/form-data, or the file part type is not a CSV type.",
    },
  },
  {
    method: "get",
    path: "/api/imports/{importId}",
    operationId: "getImport",
    tag: "Imports",
    summary: "Fetch a stored Import_Result",
    pathParams: api.ImportPathSchema,
    responses: { 200: { description: "The stored import.", content: { "application/json": "ImportRecord" } } },
    errors: { 404: "NOT_FOUND: the import is missing or belongs to another Demo_Session (uniform body)." },
  },
  {
    method: "get",
    path: "/api/runs",
    operationId: "listRuns",
    tag: "Runs",
    summary: "List the session's runs and the latest run ID",
    responses: { 200: { description: "Runs ordered by creation time; `latestRunId` is null when the session has none.", content: { "application/json": "RunList" } } },
  },
  {
    method: "post",
    path: "/api/runs",
    operationId: "createRun",
    tag: "Runs",
    summary: "Create and reconcile a run from a bank import and a ledger import",
    body: {
      mediaType: "application/json",
      schema: "CreateRunRequest",
      description: "The same Idempotency_Key with the same payload replays the run (200); with another payload it is 409 IDEMPOTENCY_KEY_CONFLICT.",
    },
    responses: {
      201: { description: "New run.", content: { "application/json": "RunCreated" }, requiredHeaders: ["Location"] },
      200: { description: "Replayed run (same Idempotency_Key and payload).", content: { "application/json": "RunCreated" }, requiredHeaders: ["Location"] },
    },
    errors: {
      400: "RULE_CONFIG_INVALID, IMPORT_SOURCE_MISMATCH and Rule_Config issues under `body.ruleConfig.`.",
      404: "NOT_FOUND: an import is missing or belongs to another Demo_Session (uniform body).",
      409: "IDEMPOTENCY_KEY_CONFLICT, ACCOUNT_SCOPE_MISMATCH.",
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not application/json.",
      429: "SESSION_LIMIT_EXCEEDED: the session already holds 20 runs or 2,000 audit records.",
    },
  },
  {
    method: "get",
    path: "/api/runs/{runId}",
    operationId: "getRun",
    tag: "Runs",
    summary: "Fetch the Reconciliation_Run contract (imports, Rule_Config, result and summary)",
    pathParams: api.RunPathSchema,
    responses: { 200: { description: "The run with every Manual_Decision applied.", content: { "application/json": "ReconciliationRun" } } },
    errors: { 404: NOT_FOUND_RUN },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/dashboard",
    operationId: "getRunDashboard",
    tag: "Runs",
    summary: "Per-currency dashboard figures and timeline",
    pathParams: api.RunPathSchema,
    responses: { 200: { description: "Dashboard view.", content: { "application/json": "Dashboard" } } },
    errors: { 404: NOT_FOUND_RUN },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/movements",
    operationId: "listRunMovements",
    tag: "Runs",
    summary: `Movement table: search, filters, sorting and ${String(PAGE_SIZE)}-row pages`,
    pathParams: api.RunPathSchema,
    query: MovementQuerySchema,
    responses: { 200: { description: "One page of movements.", content: { "application/json": "MovementTable" } } },
    errors: { 400: "Query issues such as PAGE_INVALID, SORT_INVALID, DATE_RANGE_INVALID, AMOUNT_RANGE_CURRENCY_REQUIRED.", 404: NOT_FOUND_RUN },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/pending",
    operationId: "listRunPendingMovements",
    tag: "Runs",
    summary: "Pending_Review and Unmatched movements with the Reversal history",
    pathParams: api.RunPathSchema,
    query: PendingMovementQuerySchema,
    responses: { 200: { description: "One page of pending movements and every Reversal of the run.", content: { "application/json": "PendingMovements" } } },
    errors: { 400: "Query issues such as PAGE_INVALID, SORT_INVALID, DATE_RANGE_INVALID, AMOUNT_RANGE_CURRENCY_REQUIRED.", 404: NOT_FOUND_RUN },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/matches",
    operationId: "listRunMatches",
    tag: "Runs",
    summary: "Match list filtered by Match_Status and rule",
    pathParams: api.RunPathSchema,
    query: MatchQuerySchema,
    responses: { 200: { description: "One page of matches.", content: { "application/json": "MatchTable" } } },
    errors: { 400: "Query issues such as PAGE_INVALID or DUPLICATE_VALUE.", 404: NOT_FOUND_RUN },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/matches/{matchId}",
    operationId: "getRunMatch",
    tag: "Runs",
    summary: "Match detail with both movements, Evidence and decision history",
    pathParams: api.MatchPathSchema,
    responses: { 200: { description: "Match detail.", content: { "application/json": "MatchDetail" } } },
    errors: { 404: "NOT_FOUND: the run or match is missing or belongs to another Demo_Session (uniform body)." },
  },
  {
    method: "get",
    path: "/api/runs/{runId}/anomalies",
    operationId: "listRunAnomalies",
    tag: "Runs",
    summary: "Anomaly center list filtered by Anomaly_Type",
    pathParams: api.RunPathSchema,
    query: AnomalyQuerySchema,
    responses: { 200: { description: "One page of anomalies.", content: { "application/json": "AnomalyTable" } } },
    errors: { 400: "Query issues such as PAGE_INVALID or DUPLICATE_VALUE.", 404: NOT_FOUND_RUN },
  },
  {
    method: "post",
    path: "/api/runs/{runId}/decisions",
    operationId: "decideMatch",
    tag: "Review",
    summary: "Approve, reject or reverse a Match",
    description:
      "Checks the Idempotency_Key first, then the expected Run_Version, then the reason and the transition. A success increments the Run_Version by 1. Manual pairing (`pair`) is P1 and answers 400 with issue DECISION_KIND_UNSUPPORTED at `body.kind`.",
    pathParams: api.RunPathSchema,
    body: { mediaType: "application/json", schema: "DecisionRequest", description: "The decision and its Idempotency_Key." },
    responses: { 200: { description: "Recorded (or replayed) decision and every Match_Status change.", content: { "application/json": "DecisionResponse" } } },
    errors: {
      400: "REASON_INVALID, DECISION_KIND_UNSUPPORTED (issue).",
      404: "NOT_FOUND: the run or match is missing or belongs to another Demo_Session (uniform body).",
      409: "VERSION_CONFLICT, IDEMPOTENCY_KEY_CONFLICT, INVALID_TRANSITION, MOVEMENT_ALREADY_RECONCILED.",
      429: AUDIT_FULL_SESSION,
      503: AUDIT_FULL_PROCESS,
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not application/json.",
    },
  },
  {
    method: "post",
    path: "/api/runs/{runId}/explanations",
    operationId: "explainAnomaly",
    tag: "Review",
    summary: "Explain one anomaly (read-only; the AI explains, never decides)",
    description:
      "Returns a Deterministic, Simulated_AI or AI Explanation according to the AI_Mode. A discarded or skipped generative response falls back to the deterministic Explanation with a Fallback_Reason_Code. Changes no Match_Status, amount or movement.",
    pathParams: api.RunPathSchema,
    body: { mediaType: "application/json", schema: "ExplanationRequest", description: "The anomaly to explain." },
    responses: { 200: { description: "The Explanation.", content: { "application/json": "ExplanationResponse" } } },
    errors: {
      404: "NOT_FOUND: the run or anomaly is missing or belongs to another Demo_Session (uniform body).",
      429: AUDIT_FULL_SESSION,
      503: AUDIT_FULL_PROCESS,
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not application/json.",
    },
    explanationRateLimit: true,
  },
  {
    method: "get",
    path: "/api/runs/{runId}/export",
    operationId: "exportRun",
    tag: "Runs",
    summary: "Export the run as CSV or as the JSON RunExport contract",
    pathParams: api.RunPathSchema,
    query: api.ExportQuerySchema,
    responses: {
      200: {
        description: "Attachment `<runId>-reconciliation.<format>` with the Manual_Decisions applied.",
        content: { "text/csv": "CsvExport", "application/json": "RunExport" },
        requiredHeaders: ["ContentDisposition"],
      },
    },
    errors: { 400: "EXPORT_FORMAT_INVALID (issue at `query.format`).", 404: NOT_FOUND_RUN, 429: AUDIT_FULL_SESSION, 503: AUDIT_FULL_PROCESS },
  },
  {
    method: "post",
    path: "/api/session/delete",
    operationId: "deleteSessionData",
    tag: "Session",
    summary: "Delete my data: erase every record of the Demo_Session",
    responses: { 204: { description: "Session data deleted; the session cookie is cleared.", requiredHeaders: ["SetSessionCookie"] } },
  },
  {
    method: "get",
    path: "/api/config/defaults",
    operationId: "getConfigDefaults",
    tag: "Session",
    summary: "Default Rule_Config, Currency_Table, Import_Profiles, effective AI_Mode and limits",
    responses: { 200: { description: "Defaults for the configuration and import screens.", content: { "application/json": "ConfigDefaults" } } },
  },
  {
    method: "post",
    path: "/api/config/validate",
    operationId: "validateRuleConfigDraft",
    tag: "Session",
    summary: "Convert and validate a configuration screen draft into a Rule_Config (nothing is stored)",
    description:
      "Amount limits arrive as decimal strings in major units and become bigint Minor_Units with the Scale of the process Currency_Table; the result is checked like a Rule_Config of POST /api/runs.",
    body: { mediaType: "application/json", schema: "RuleConfigDraft", description: "Every value as the text the user typed." },
    responses: { 200: { description: "The Rule_Config and the normalized draft.", content: { "application/json": "ConfigValidation" } } },
    errors: {
      400: "Rule_Config issues with paths such as `body.dateToleranceDays` or `body.feeMaxAmount.USD`.",
      415: "UNSUPPORTED_MEDIA_TYPE: the body is not application/json.",
    },
  },
];

// ---------------------------------------------------------------- error responses

const COMMON_ERRORS: Readonly<Record<ErrorStatus, string | undefined>> = {
  400: "VALIDATION_FAILED with `issues` (stable codes and field paths), or BODY_INVALID (malformed body or Content-Length).",
  404: undefined,
  409: undefined,
  413: `PAYLOAD_TOO_LARGE: the body exceeds ${String(MAX_REQUEST_BODY_BYTES)} bytes (2 MB + 64 KB).`,
  415: undefined,
  403: undefined,
  429: "RATE_LIMIT_EXCEEDED: more than 60 requests per minute for the Demo_Session, or more than 300 per minute process-wide for requests without a Demo_Session.",
  500: "INTERNAL_ERROR: no stack trace or internal detail.",
  503: undefined,
};

const STATUS_TEXT: Readonly<Record<ErrorStatus, string>> = {
  400: "Bad request",
  403: "Forbidden",
  404: "Not found",
  409: "Conflict",
  413: "Payload too large",
  415: "Unsupported media type",
  429: "Too many requests",
  500: "Internal error",
  503: "Capacity exceeded",
};

const ERROR_STATUSES: readonly ErrorStatus[] = [400, 403, 404, 409, 413, 415, 429, 500, 503];

function errorDescription(operation: ApiOperation, status: ErrorStatus): string | undefined {
  const parts: string[] = [];
  const common = COMMON_ERRORS[status];
  if (common !== undefined) parts.push(common);
  if (status === 403 && operation.method === "post") {
    parts.push("CROSS_SITE_REQUEST_REJECTED: the `Origin` or `Sec-Fetch-Site` header shows a request from another site or origin.");
  }
  if (status === 429 && operation.explanationRateLimit === true) parts.push("RATE_LIMIT_EXCEEDED also after 5 Explanation requests per minute.");
  if (status === 429 && operation.createsSession === true) parts.push("RATE_LIMIT_EXCEEDED also when more than 30 new Demo_Sessions per minute are requested process-wide.");
  if (status === 503 && operation.createsSession === true) parts.push("CAPACITY_EXCEEDED: creating the Demo_Session would exceed Max_Active_Sessions.");
  const specific = operation.errors?.[status];
  if (specific !== undefined) parts.push(specific);
  return parts.length === 0 ? undefined : `${STATUS_TEXT[status]}. ${parts.join(" ")}`;
}

// ---------------------------------------------------------------- JSON Schema conversion

type JsonObject = Record<string, unknown>;

const SCHEMA_REF_PREFIX = "#/components/schemas/";

/**
 * Calendar dates and timestamps are checked with refinements, which JSON
 * Schema cannot carry; the document adds the standard format and the shape.
 */
const STRING_FORMATS: ReadonlyMap<z.ZodType, JsonObject> = new Map<z.ZodType, JsonObject>([
  [CalendarDateSchema, { format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }],
  [UtcTimestampSchema, { format: "date-time", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?Z$" }],
]);

const TO_JSON_SCHEMA_OPTIONS = {
  target: "draft-2020-12",
  io: "input",
  unrepresentable: "throw",
  cycles: "ref",
  reused: "inline",
  override: (context: { readonly zodSchema: unknown; readonly jsonSchema: JsonObject }) => {
    const extra = STRING_FORMATS.get(context.zodSchema as z.ZodType);
    if (extra !== undefined) Object.assign(context.jsonSchema, extra);
  },
} as const;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Drops the per-schema `$schema` and `$id`: the document's `jsonSchemaDialect` names the dialect. */
function stripSchemaHeader(schema: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema" && key !== "$id"));
}

function componentSchemas(): JsonObject {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(COMPONENT_SCHEMAS)) registry.add(schema, { id });
  const generated = z.toJSONSchema(registry, { ...TO_JSON_SCHEMA_OPTIONS, uri: (id) => `${SCHEMA_REF_PREFIX}${id}` });
  const schemas: JsonObject = {};
  for (const [id, schema] of Object.entries(generated.schemas)) schemas[id] = stripSchemaHeader(schema);
  return schemas;
}

/** Standalone JSON Schema of a path or query object (primitives only, no component references). */
function objectSchema(schema: z.ZodObject): { readonly properties: Readonly<Record<string, JsonObject>>; readonly required: ReadonlySet<string> } {
  const generated = stripSchemaHeader(z.toJSONSchema(schema, TO_JSON_SCHEMA_OPTIONS));
  const properties = isObject(generated.properties) ? (generated.properties as Record<string, JsonObject>) : {};
  const required = Array.isArray(generated.required) ? (generated.required as string[]) : [];
  return { properties, required: new Set(required) };
}

function parameters(operation: ApiOperation): JsonObject[] {
  const result: JsonObject[] = [];
  if (operation.pathParams !== undefined) {
    const { properties } = objectSchema(operation.pathParams);
    for (const [name, schema] of Object.entries(properties)) result.push({ name, in: "path", required: true, schema });
  }
  if (operation.query !== undefined) {
    const { properties, required } = objectSchema(operation.query);
    for (const [name, schema] of Object.entries(properties)) {
      const list = schema.type === "array";
      result.push({
        name,
        in: "query",
        required: required.has(name),
        schema,
        style: "form",
        explode: true,
        ...(list ? { description: "Repeated keys or comma-separated values. Empty values are ignored." } : {}),
      });
    }
  }
  return result;
}

function ref(name: ComponentName): JsonObject {
  return { $ref: `${SCHEMA_REF_PREFIX}${name}` };
}

const HEADER_FIELD: Readonly<Record<HeaderName, string>> = {
  Location: "Location",
  RetryAfter: "Retry-After",
  SetSessionCookie: "Set-Cookie",
  ContentDisposition: "Content-Disposition",
};

/** Header objects of a response: required ones inline with `required: true`, the others by reference. */
function headerRefs(names: readonly HeaderName[], required: readonly HeaderName[]): JsonObject | undefined {
  const all = [...new Set([...names, ...required])];
  if (all.length === 0) return undefined;
  return Object.fromEntries(
    all.map((name) => [
      HEADER_FIELD[name],
      required.includes(name) ? { ...HEADERS[name], required: true } : { $ref: `#/components/headers/${name}` },
    ]),
  );
}

function responses(operation: ApiOperation): JsonObject {
  const result: JsonObject = {};
  for (const [status, response] of Object.entries(operation.responses)) {
    const headers = headerRefs([...(response.headers ?? []), "SetSessionCookie"], response.requiredHeaders ?? []);
    result[status] = {
      description: response.description,
      ...(headers === undefined ? {} : { headers }),
      ...(response.content === undefined
        ? {}
        : { content: Object.fromEntries(Object.entries(response.content).map(([mediaType, schema]) => [mediaType, { schema: ref(schema) }])) }),
    };
  }
  for (const status of ERROR_STATUSES) {
    const description = errorDescription(operation, status);
    if (description === undefined) continue;
    const headers = headerRefs(status === 429 ? ["RetryAfter", "SetSessionCookie"] : ["SetSessionCookie"], []);
    result[String(status)] = { description, headers, content: { "application/json": { schema: ref("ErrorEnvelope") } } };
  }
  return result;
}

function operationObject(operation: ApiOperation): JsonObject {
  const params = parameters(operation);
  return {
    operationId: operation.operationId,
    tags: [operation.tag],
    summary: operation.summary,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    ...(params.length === 0 ? {} : { parameters: params }),
    ...(operation.body === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            description: operation.body.description,
            content: {
              [operation.body.mediaType]: {
                schema: ref(operation.body.schema),
                ...(operation.body.mediaType === "multipart/form-data"
                  ? { encoding: { file: { contentType: "text/csv, application/csv, text/plain, application/vnd.ms-excel, application/octet-stream" } } }
                  : {}),
              },
            },
          },
        }),
    responses: responses(operation),
  };
}

const DESCRIPTION = [
  "HTTP_API of FiscalBridge AI, a bank reconciliation demo. Demo with synthetic data. Not production financial software.",
  "",
  `Every endpoint is scoped to the anonymous Demo_Session identified by the \`${SESSION_COOKIE_NAME}\` cookie. Sessions are created lazily: only POST /api/demo and POST /api/imports create a Demo_Session (and send a Set-Cookie header) when the request has no valid session cookie. Every other request without one runs anonymously and sees no data. State-changing requests from another site or origin are rejected with 403. There is no other authentication. A resource of another Demo_Session answers the same 404 body as a missing one.`,
  "",
  "Amounts: Minor_Units travel as base-10 integer strings, never JSON numbers. Every response carries `Cache-Control: no-store`, a Content-Security-Policy with `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`.",
  "",
  "Errors use one envelope, `{ error: { code, message, issues? } }`, with no stack trace. Any other `/api/...` path answers the uniform 404.",
].join("\n");

/** The OpenAPI 3.1 document of the HTTP_API, built from `API_OPERATIONS`. */
export function buildOpenApiDocument(): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const operation of API_OPERATIONS) {
    const item = paths[operation.path] ?? {};
    item[operation.method] = operationObject(operation);
    paths[operation.path] = item;
  }
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: "FiscalBridge AI HTTP API",
      version: `${String(CONTRACT_VERSION)}.0.0`,
      summary: "Deterministic bank-to-ledger reconciliation with explain-only AI (synthetic demo data only).",
      description: DESCRIPTION,
      license: { name: "Apache License 2.0", identifier: "Apache-2.0" },
    },
    servers: [{ url: "/", description: "The FiscalBridge AI Web_App origin." }],
    tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
    paths,
    components: {
      schemas: componentSchemas(),
      headers: HEADERS,
      securitySchemes: {
        demoSession: {
          type: "apiKey",
          in: "cookie",
          name: SESSION_COOKIE_NAME,
          description: "Anonymous Demo_Session cookie. Optional: without it, data-storing operations create a session and all others run without data, so no operation requires it.",
        },
      },
    },
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isObject(value)) return value;
  const sorted: JsonObject = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortKeys(value[key]);
  return sorted;
}

/** Byte-stable JSON text of the document: sorted keys, two-space indentation, trailing newline. */
export function serializeOpenApiDocument(document: JsonObject): string {
  return `${JSON.stringify(sortKeys(document), null, 2)}\n`;
}
