import "server-only";

import {
  ExplanationSchema,
  ManualDecisionSchema,
  ReconciliationRunSchema,
  RuleConfigSchema,
  encodeContract,
  serializeContract,
  type CurrencyTable,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import {
  AnomalyQuerySchema,
  MatchQuerySchema,
  MovementQuerySchema,
  PendingMovementQuerySchema,
} from "@fiscalbridge/reconciliation-application";
import { checkRuleConfig } from "@fiscalbridge/reconciliation-core";
import { validationErrorResponse } from "../http/errors";
import { contractJson, viewJson, type ApiHandler } from "../http/handler";
import {
  CreateRunBodySchema,
  DecisionBodySchema,
  ExplanationBodySchema,
  ExportQuerySchema,
  MatchPathSchema,
  RunPathSchema,
} from "./openapi/schemas";
import { internalError, parseJsonBody, parseQuery, parseWith, prefixIssues, useCaseError, type Parsed } from "./request";

/*
 * Run endpoints (Requirements 6.21, 8.2-8.14, 9.1-9.8, 10.8, 11.2-11.6, 13.1,
 * 13.2, 13.4, 14.3, 15.6, 17.2; design §9).
 *
 *   GET  /api/runs                         runs of the session + latestRunId
 *   POST /api/runs                         create a run (JSON body below)
 *   GET  /api/runs/:runId                  the ReconciliationRun contract (imports, Rule_Config, result, summary)
 *   GET  /api/runs/:runId/dashboard        per-currency figures and timeline
 *   GET  /api/runs/:runId/movements        movement table: search, statuses, anomalyTypes, source,
 *                                          direction, currency, dateFrom, dateTo, amountMin, amountMax,
 *                                          sortBy, sortDirection, page
 *   GET  /api/runs/:runId/pending          pending movements (same filters, no statuses) + Reversal history
 *   GET  /api/runs/:runId/matches          match list: statuses, ruleIds, page
 *   GET  /api/runs/:runId/matches/:matchId match detail with Evidence and decision history
 *   GET  /api/runs/:runId/anomalies        anomaly list: types, page
 *   POST /api/runs/:runId/decisions        approve | reject | reverse
 *   POST /api/runs/:runId/explanations     explain one anomaly (read-only, 5/min)
 *   GET  /api/runs/:runId/export?format=csv|json   attachment `<runId>-reconciliation.<format>`
 *
 * Idempotency_Key: sent as the `idempotencyKey` body field (a UUID) on both
 * write endpoints, so it is part of the validated payload and of the OpenAPI
 * schema. A retry with the same key and payload replays the original outcome
 * (200); the same key with another payload is 409 IDEMPOTENCY_KEY_CONFLICT.
 *
 * Decisions: `kind` is approve, reject or reverse. `pair` (manual pairing) is
 * P1 and answers 400 VALIDATION_FAILED with issue DECISION_KIND_UNSUPPORTED at
 * `body.kind`; no state changes.
 *
 * A malformed path parameter is 400; a run, match or anomaly that is missing
 * or belongs to another Demo_Session is the uniform 404 (Requirement 14.3).
 */

type RunParams = { runId: string };
type MatchParams = { runId: string; matchId: string };

const MOVEMENT_QUERY_SHAPE = { lists: ["statuses", "anomalyTypes"], integers: ["page"] } as const;
const MATCH_QUERY_SHAPE = { lists: ["statuses", "ruleIds"], integers: ["page"] } as const;
const ANOMALY_QUERY_SHAPE = { lists: ["types"], integers: ["page"] } as const;

function runPath(params: RunParams): Parsed<{ runId: string }> {
  return parseWith(RunPathSchema, params, "path");
}

// ---------------------------------------------------------------- run list and creation

export const getRuns: ApiHandler<Record<string, never>> = async (context) => {
  const listed = await context.useCases.listRuns({ sessionId: context.sessionId });
  return listed.ok ? viewJson(listed.value) : useCaseError(context, listed.error);
};

/** Validates a Rule_Config payload against the schema and the process Currency_Table, with field paths. */
function parseRuleConfig(input: unknown, currencyTable: CurrencyTable): Parsed<RuleConfig> {
  const decoded = parseWith(RuleConfigSchema, input, "body.ruleConfig");
  if (!decoded.ok) return decoded;
  const checked = checkRuleConfig(decoded.value, currencyTable);
  return checked.ok
    ? { ok: true, value: checked.value }
    : { ok: false, response: validationErrorResponse(prefixIssues("body.ruleConfig", checked.issues)) };
}

export const postRun: ApiHandler<Record<string, never>> = async (context) => {
  const body = await parseJsonBody(context.request, CreateRunBodySchema);
  if (!body.ok) return body.response;
  const { bankImportId, ledgerImportId, idempotencyKey } = body.value;
  let ruleConfig: RuleConfig | undefined;
  if (body.value.ruleConfig !== undefined) {
    const parsed = parseRuleConfig(body.value.ruleConfig, context.container.currencyTable);
    if (!parsed.ok) return parsed.response;
    ruleConfig = parsed.value;
  }
  const created = await context.useCases.createRun({
    sessionId: context.sessionId,
    bankImportId,
    ledgerImportId,
    idempotencyKey,
    ...(ruleConfig === undefined ? {} : { ruleConfig }),
  });
  if (!created.ok) return useCaseError(context, created.error);
  const { run } = created.value;
  return viewJson(
    { runId: run.runId, runVersion: run.runVersion, created: created.value.created, accountScopeId: run.accountScopeId, createdAt: run.createdAt },
    { status: created.value.created ? 201 : 200, headers: { Location: `/api/runs/${encodeURIComponent(run.runId)}` } },
  );
};

// ---------------------------------------------------------------- run queries

export const getRun: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const found = await context.useCases.getRun({ sessionId: context.sessionId, runId: path.value.runId });
  if (!found.ok) return useCaseError(context, found.error);
  return contractJson(serializeContract(ReconciliationRunSchema, found.value));
};

export const getRunDashboard: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const dashboard = await context.useCases.getDashboard({ sessionId: context.sessionId, runId: path.value.runId });
  return dashboard.ok ? viewJson(dashboard.value) : useCaseError(context, dashboard.error);
};

export const getRunMovements: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const query = parseQuery(context.request, MovementQuerySchema, MOVEMENT_QUERY_SHAPE);
  if (!query.ok) return query.response;
  const listed = await context.useCases.listMovements({ sessionId: context.sessionId, runId: path.value.runId, query: query.value });
  return listed.ok ? viewJson(listed.value) : useCaseError(context, listed.error);
};

export const getRunPending: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const query = parseQuery(context.request, PendingMovementQuerySchema, MOVEMENT_QUERY_SHAPE);
  if (!query.ok) return query.response;
  const listed = await context.useCases.listPendingMovements({ sessionId: context.sessionId, runId: path.value.runId, query: query.value });
  return listed.ok ? viewJson(listed.value) : useCaseError(context, listed.error);
};

export const getRunMatches: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const query = parseQuery(context.request, MatchQuerySchema, MATCH_QUERY_SHAPE);
  if (!query.ok) return query.response;
  const listed = await context.useCases.listMatches({ sessionId: context.sessionId, runId: path.value.runId, query: query.value });
  return listed.ok ? viewJson(listed.value) : useCaseError(context, listed.error);
};

export const getRunMatch: ApiHandler<MatchParams> = async (context) => {
  const path = parseWith(MatchPathSchema, context.params, "path");
  if (!path.ok) return path.response;
  const detail = await context.useCases.getMatchDetail({ sessionId: context.sessionId, ...path.value });
  return detail.ok ? viewJson(detail.value) : useCaseError(context, detail.error);
};

export const getRunAnomalies: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const query = parseQuery(context.request, AnomalyQuerySchema, ANOMALY_QUERY_SHAPE);
  if (!query.ok) return query.response;
  const listed = await context.useCases.listAnomalies({ sessionId: context.sessionId, runId: path.value.runId, query: query.value });
  return listed.ok ? viewJson(listed.value) : useCaseError(context, listed.error);
};

// ---------------------------------------------------------------- decisions

export const postRunDecision: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const body = await parseJsonBody(context.request, DecisionBodySchema);
  if (!body.ok) return body.response;
  const { kind, ...decision } = body.value;
  const input = { sessionId: context.sessionId, runId: path.value.runId, ...decision };
  const { useCases } = context;
  const decided =
    kind === "approve" ? await useCases.approveMatch(input) : kind === "reject" ? await useCases.rejectMatch(input) : await useCases.reverseMatch(input);
  if (!decided.ok) return useCaseError(context, decided.error);
  const recorded = encodeContract(ManualDecisionSchema, decided.value.decision);
  if (!recorded.ok) return internalError(context, "MANUAL_DECISION_UNENCODABLE");
  return viewJson({
    runId: decided.value.run.runId,
    runVersion: decided.value.runVersion,
    replayed: decided.value.replayed,
    decision: recorded.value,
    transitions: decided.value.transitions,
  });
};

// ---------------------------------------------------------------- explanations

/** Read-only: no Match_Status, amount or movement changes (Requirement 10.8). */
export const postRunExplanation: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const body = await parseJsonBody(context.request, ExplanationBodySchema);
  if (!body.ok) return body.response;
  const explained = await context.useCases.requestExplanation({
    sessionId: context.sessionId,
    runId: path.value.runId,
    anomalyId: body.value.anomalyId,
  });
  if (!explained.ok) return useCaseError(context, explained.error);
  const explanation = encodeContract(ExplanationSchema, explained.value.explanation);
  if (!explanation.ok) return internalError(context, "EXPLANATION_UNENCODABLE");
  const { runId, runVersion, anomalyId, source, fallbackReason } = explained.value;
  return viewJson({ runId, runVersion, anomalyId, source, ...(fallbackReason === undefined ? {} : { fallbackReason }), explanation: explanation.value });
};

// ---------------------------------------------------------------- export

export const getRunExport: ApiHandler<RunParams> = async (context) => {
  const path = runPath(context.params);
  if (!path.ok) return path.response;
  const query = parseQuery(context.request, ExportQuerySchema);
  if (!query.ok) return query.response;
  const exported = await context.useCases.exportRun({ sessionId: context.sessionId, runId: path.value.runId, format: query.value.format });
  if (!exported.ok) return useCaseError(context, exported.error);
  // The file name comes only from the Run ID and a fixed suffix (Requirement 13.4).
  return new Response(exported.value.body, {
    status: 200,
    headers: {
      "Content-Type": exported.value.contentType,
      "Content-Disposition": `attachment; filename="${exported.value.filename}"`,
    },
  });
};
