/**
 * `exportRun` use case (Requirements 13.1, 13.2, 13.4, 14.2, 14.3, 16.1, 16.2;
 * design §3.6, §9 `GET /api/runs/:id/export?format=csv|json`).
 *
 * Exports one Reconciliation_Run of the Demo_Session with every Manual_Decision
 * applied. The stored run already carries the Reconciliation_Result after each
 * decision (decisions commit the new result atomically with the decision), so
 * nothing is recomputed here and no amount is touched.
 *
 * - `csv`: `exportCsv` from reconciliation-importers (Requirement 13.1 columns,
 *   Default_Format_Profile, formula-injection prefix of Requirement 13.3,
 *   `latest_manual_decision` from the run's Manual_Decisions).
 * - `json`: the `RunExport` contract serialized with `serializeContract`: the
 *   run (with its Reconciliation_Result) and its Manual_Decisions, with
 *   `contractVersion` and Minor_Units as base-10 strings (Requirements 13.2,
 *   4.2). `parseContractJson(RunExportSchema, body)` returns an equal value.
 *
 * Consistency without a lock: the run is read first, then its decisions. A
 * decision committed in between has `expectedRunVersion >= run.runVersion`
 * and is left out, so the decisions always match the exported result.
 *
 * Steps, stopping at the first failure:
 * 1. Demo_Session ID → `SESSION_ID_INVALID` (not audited: no Audit_Log scope).
 * 2. Run ID → `RUN_ID_INVALID`; format `csv` or `json` → `EXPORT_FORMAT_INVALID`.
 * 3. Run of this session → `RUN_NOT_FOUND` (another session's run is reported
 *    the same way, Requirement 14.3).
 * 4. Build the body, then append the `OK` audit record. Only when the append
 *    succeeds is the body returned; a session erased meanwhile yields
 *    `SESSION_NOT_FOUND` and no data.
 *
 * File name (Requirement 13.4): the Run ID and a fixed suffix only,
 * `<runId>-reconciliation.csv` or `.json`. Run ID characters outside
 * `[A-Za-z0-9_.-]` (the identifier grammar also allows `:`) become `_`.
 *
 * Audit (Requirements 16.1, 16.2): action `export_run`, actor the Demo_Session
 * ID hash, `entityIds` `[runId]` once the Run ID is valid, the exported
 * Run_Version on success (current one on a later failure), outcome `OK` or the
 * error code. No exported content, file name or raw import content is audited.
 */
import {
  AuditRecordSchema,
  CONTRACT_VERSION,
  DemoSessionIdSchema,
  RunExportSchema,
  RunIdSchema,
  err,
  isUtcTimestamp,
  ok,
  serializeContract,
  validate,
  type AuditRecord,
  type DemoSessionId,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { exportCsv } from "@fiscalbridge/reconciliation-importers";
import type { AuditLogRepo, ClockPort, IdGeneratorPort, ManualDecisionRepo, RunRepo } from "../ports.js";
import { sessionActorHash } from "./session.js";

/** Supported export formats. */
export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Content type per format. */
export const EXPORT_CONTENT_TYPES: Readonly<Record<ExportFormat, string>> = Object.freeze({
  csv: "text/csv; charset=utf-8",
  json: "application/json",
});

/** Fixed file-name suffix appended to the Run ID (Requirement 13.4). */
export const EXPORT_FILE_SUFFIX = "-reconciliation";

/** Ports needed by `exportRun`. */
export interface ExportRunDeps {
  readonly runs: RunRepo;
  readonly decisions: ManualDecisionRepo;
  readonly audit: AuditLogRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
}

/** An export request. Strings are untrusted and validated here. */
export interface ExportRunInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly format: string;
}

export interface ExportRunOutput {
  readonly runId: string;
  /** Run_Version of the exported state. */
  readonly runVersion: number;
  readonly format: ExportFormat;
  /** `<runId>-reconciliation.<format>`. */
  readonly filename: string;
  readonly contentType: string;
  readonly body: string;
}

export type ExportRunErrorCode =
  | "SESSION_ID_INVALID"
  | "RUN_ID_INVALID"
  | "EXPORT_FORMAT_INVALID"
  | "RUN_NOT_FOUND"
  | "SESSION_NOT_FOUND"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

type ExportRunResult = Result<ExportRunOutput, ExportRunErrorCode>;

function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === "string" && (EXPORT_FORMATS as readonly string[]).includes(value);
}

/** File name from the Run ID and the fixed suffix only. */
export function exportFileName(runId: string, format: ExportFormat): string {
  return `${runId.replace(/[^A-Za-z0-9_.-]/g, "_")}${EXPORT_FILE_SUFFIX}.${format}`;
}

interface ExportContext {
  readonly deps: ExportRunDeps;
  readonly sessionId: DemoSessionId;
  entityIds: readonly string[];
  runVersion?: number;
}

function auditRecord(context: ExportContext, outcomeCode: string): AuditRecord {
  const timestamp = context.deps.clock.nowUtc();
  if (!isUtcTimestamp(timestamp)) {
    throw new TypeError("ClockPort.nowUtc() must return an ISO 8601 UTC timestamp");
  }
  const checked = validate(AuditRecordSchema, {
    recordId: context.deps.ids.recordId(),
    timestamp,
    actor: sessionActorHash(context.sessionId),
    action: "export_run",
    entityIds: [...context.entityIds],
    ...(context.runVersion === undefined ? {} : { runVersion: context.runVersion }),
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Export audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

async function fail(context: ExportContext, code: ExportRunErrorCode): Promise<ExportRunResult> {
  const appended = await context.deps.audit.append(context.sessionId, auditRecord(context, code));
  return appended.ok ? err(code) : err(appended.error);
}

/**
 * Exports a run as CSV (Requirement 13.1) or as the JSON `RunExport` contract
 * (Requirement 13.2), with the Manual_Decisions applied. Read-only apart from
 * the audit record.
 */
export async function exportRun(deps: ExportRunDeps, input: ExportRunInput): Promise<ExportRunResult> {
  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const context: ExportContext = { deps, sessionId: session.value, entityIds: [] };
  // Refuse first when this operation could not be recorded (Requirement 16.4).
  const room = await deps.audit.canAppend(context.sessionId, 1);
  if (!room.ok) return err(room.error);

  const runId = validate(RunIdSchema, input.runId);
  if (!runId.ok) return fail(context, "RUN_ID_INVALID");
  context.entityIds = [runId.value];
  const format: unknown = input.format;
  if (!isExportFormat(format)) return fail(context, "EXPORT_FORMAT_INVALID");

  const run = await deps.runs.get(context.sessionId, runId.value);
  if (run === undefined) return fail(context, "RUN_NOT_FOUND");
  context.runVersion = run.runVersion;
  // Decisions committed after the run was read are not part of this snapshot.
  const decisions = (await deps.decisions.list(context.sessionId, runId.value)).filter(
    (decision) => decision.expectedRunVersion < run.runVersion,
  );

  let body: string;
  if (format === "csv") {
    body = exportCsv(run, run.result, { decisions });
  } else {
    const serialized = serializeContract(RunExportSchema, {
      contractVersion: CONTRACT_VERSION,
      run,
      manualDecisions: decisions,
    });
    if (!serialized.ok) {
      throw new TypeError(`Stored run cannot be serialized: ${serialized.issues.map((issue) => issue.code).join(", ")}`);
    }
    body = serialized.value;
  }

  const appended = await deps.audit.append(context.sessionId, auditRecord(context, "OK"));
  if (!appended.ok) return err(appended.error);
  return ok({
    runId: runId.value,
    runVersion: run.runVersion,
    format,
    filename: exportFileName(runId.value, format),
    contentType: EXPORT_CONTENT_TYPES[format],
    body,
  });
}
