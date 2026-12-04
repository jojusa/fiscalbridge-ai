/**
 * `requestExplanation` use case (Requirements 10.1, 10.8, 10.10, 10.11, 14.2,
 * 14.3, 16.1, 16.2; design §7, §9 `POST /api/runs/:id/anomalies/:anomalyId/explanation`;
 * financial invariant 10: AI explains, never decides).
 *
 * Explains one Anomaly of one Reconciliation_Run of the Demo_Session. The
 * use case is read-only: it reads the stored run and never writes it. No
 * Match_Status, amount or movement changes and no movement is created from
 * Explanation content (Requirement 10.8). The only writes are the Audit_Log
 * record and, in AI modes, the session-scoped Explanation cache entry and
 * LLM call counter, both owned by the AI_Explainer through `ExplanationRepo`.
 *
 * Explanation mode, chosen by the composition root:
 * - `explainer: null` (AI_Mode `deterministic`): `explainDeterministic` from
 *   the Evidence only. No cache, no quota, no LLM_Provider (Requirement 10.16).
 * - `explainer: AiExplainer` (AI_Mode `simulated` or `real`): the AI_Explainer
 *   built with `createAiExplainer`, whose cache and quota Ports are the
 *   Application_Layer `ExplanationRepo` (structurally compatible). It keys the
 *   cache by Demo_Session ID (Requirement 10.10), counts provider calls per
 *   session (Requirement 10.11), validates every response against the
 *   CURRENT Reconciliation_Result of the run and falls back to the
 *   deterministic Explanation with a Fallback_Reason_Code.
 *
 * Steps, stopping at the first failure:
 * 1. Demo_Session ID → `SESSION_ID_INVALID` (not audited: no Audit_Log scope).
 * 2. Run ID → `RUN_ID_INVALID`; Anomaly ID → `ANOMALY_ID_INVALID`.
 * 3. Run of this session → `RUN_NOT_FOUND` (another session's run is reported
 *    the same way, Requirement 14.3).
 * 4. Anomaly of that run → `ANOMALY_NOT_FOUND`.
 * 5. Explain with the run's current Reconciliation_Result. For an AI_Explainer
 *    the use case first asks `syntheticDataPolicy` whether every input of the
 *    stored run is authorized synthetic demo data and passes the answer as
 *    `syntheticDataAuthorized`. Without a policy, or when it returns false,
 *    throws or rejects, the answer is false: a real provider is never called
 *    for data the policy did not approve (the AI_Explainer then falls back with
 *    AI_DATA_NOT_AUTHORIZED). The policy is not consulted in AI_Mode
 *    `deterministic`.
 * 6. Append the audit record. Only when the append succeeds is the
 *    Explanation returned; a session erased meanwhile yields
 *    `SESSION_NOT_FOUND` and no data.
 *
 * Audit (Requirements 16.1, 16.2): action `request_explanation`, actor the
 * Demo_Session ID hash, `entityIds` `[runId, anomalyId]` once both IDs are
 * valid (`[runId]` when only the Run ID is), the run's Run_Version once the run
 * is found, outcome:
 * - `OK` for an accepted generative Explanation, a cache hit or a
 *   deterministic-mode Explanation;
 * - the Fallback_Reason_Code when the AI_Explainer fell back (for example
 *   `EVIDENCE_MISMATCH`, `AI_QUOTA_EXCEEDED`, `PROVIDER_TIMEOUT`);
 * - otherwise the AI_Explainer outcome code (for example `EVIDENCE_INVALID`);
 * - the error code of a failed request.
 * No prompt, model response or Explanation text is ever audited.
 */
import {
  AnomalyIdSchema,
  AuditRecordSchema,
  DemoSessionIdSchema,
  RunIdSchema,
  err,
  isUtcTimestamp,
  ok,
  validate,
  type AuditRecord,
  type DemoSessionId,
  type Explanation,
  type ExplanationSource,
  type FallbackReasonCode,
  type ReconciliationRun,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { explainDeterministic, type AiExplainer, type AiExplainOutcomeCode } from "@fiscalbridge/anomaly-analysis";
import type { AuditLogRepo, ClockPort, IdGeneratorPort, RunRepo } from "../ports.js";
import { sessionActorHash } from "./session.js";

/** Ports and the explanation mode needed by `requestExplanation`. */
export interface RequestExplanationDeps {
  readonly runs: RunRepo;
  readonly audit: AuditLogRepo;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  /**
   * The AI_Explainer for AI_Mode `simulated` or `real`, or `null` for AI_Mode
   * `deterministic` (deterministic Explanations without cache, quota or provider).
   */
  readonly explainer: AiExplainer | null;
  /**
   * Decides whether the stored run holds only authorized synthetic demo data, so a real provider
   * may receive its Evidence. Provided by the composition root, which knows what the demo data is;
   * this layer only asks. Absent means "not authorized".
   */
  readonly syntheticDataPolicy?: (run: ReconciliationRun) => boolean | Promise<boolean>;
}

/** An explanation request. Strings are untrusted and validated here. */
export interface RequestExplanationInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly anomalyId: string;
}

export interface RequestExplanationOutput {
  readonly runId: string;
  /** Run_Version of the Reconciliation_Result the Explanation was validated against. */
  readonly runVersion: number;
  readonly anomalyId: string;
  readonly explanation: Explanation;
  /** Same as `explanation.source`. */
  readonly source: ExplanationSource;
  /** Present only when a generative response was discarded or not requested. */
  readonly fallbackReason?: FallbackReasonCode;
}

export type RequestExplanationErrorCode =
  | "SESSION_ID_INVALID"
  | "RUN_ID_INVALID"
  | "ANOMALY_ID_INVALID"
  | "RUN_NOT_FOUND"
  | "ANOMALY_NOT_FOUND"
  | "SESSION_NOT_FOUND"
  | "SESSION_LIMIT_EXCEEDED"
  | "CAPACITY_EXCEEDED";

type RequestExplanationResult = Result<RequestExplanationOutput, RequestExplanationErrorCode>;

interface ExplanationContext {
  readonly deps: RequestExplanationDeps;
  readonly sessionId: DemoSessionId;
  entityIds: readonly string[];
  runVersion?: number;
}

/** Outcome codes of the AI_Explainer that count as a normal, non-fallback result. */
const AI_OK_CODES: ReadonlySet<AiExplainOutcomeCode> = new Set<AiExplainOutcomeCode>(["AI_ACCEPTED", "CACHE_HIT"]);

function auditRecord(context: ExplanationContext, outcomeCode: string): AuditRecord {
  const timestamp = context.deps.clock.nowUtc();
  if (!isUtcTimestamp(timestamp)) {
    throw new TypeError("ClockPort.nowUtc() must return an ISO 8601 UTC timestamp");
  }
  const checked = validate(AuditRecordSchema, {
    recordId: context.deps.ids.recordId(),
    timestamp,
    actor: sessionActorHash(context.sessionId),
    action: "request_explanation",
    entityIds: [...context.entityIds],
    ...(context.runVersion === undefined ? {} : { runVersion: context.runVersion }),
    outcomeCode,
  });
  if (!checked.ok) {
    throw new TypeError(`Explanation audit record is invalid: ${checked.issues.map((issue) => issue.code).join(", ")}`);
  }
  return checked.value;
}

/** The policy's answer for `run`; false when there is no policy or it fails (fail closed). */
async function isSyntheticData(deps: RequestExplanationDeps, run: ReconciliationRun): Promise<boolean> {
  if (deps.syntheticDataPolicy === undefined) return false;
  try {
    // Strictly `true`: any other answer, even a truthy one, keeps the data local.
    const answer: unknown = await deps.syntheticDataPolicy(run);
    return answer === true;
  } catch {
    return false;
  }
}

async function fail(context: ExplanationContext, code: RequestExplanationErrorCode): Promise<RequestExplanationResult> {
  const appended = await context.deps.audit.append(context.sessionId, auditRecord(context, code));
  return appended.ok ? err(code) : err(appended.error);
}

/**
 * Returns the Explanation of one Anomaly of a run of the Demo_Session.
 * Read-only apart from the audit record and the AI_Explainer's cache and quota.
 */
export async function requestExplanation(
  deps: RequestExplanationDeps,
  input: RequestExplanationInput,
): Promise<RequestExplanationResult> {
  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const context: ExplanationContext = { deps, sessionId: session.value, entityIds: [] };
  // Refuse first, before any provider call or cached Explanation, when this request could not be recorded (Requirement 16.4).
  const room = await deps.audit.canAppend(context.sessionId, 1);
  if (!room.ok) return err(room.error);

  const runId = validate(RunIdSchema, input.runId);
  if (!runId.ok) return fail(context, "RUN_ID_INVALID");
  context.entityIds = [runId.value];
  const anomalyId = validate(AnomalyIdSchema, input.anomalyId);
  if (!anomalyId.ok) return fail(context, "ANOMALY_ID_INVALID");
  context.entityIds = [runId.value, anomalyId.value];

  const run = await deps.runs.get(context.sessionId, runId.value);
  if (run === undefined) return fail(context, "RUN_NOT_FOUND");
  context.runVersion = run.runVersion;
  const anomaly = run.result.anomalies.find((candidate) => candidate.anomalyId === anomalyId.value);
  if (anomaly === undefined) return fail(context, "ANOMALY_NOT_FOUND");

  let explanation: Explanation;
  let outcomeCode: string;
  if (deps.explainer === null) {
    explanation = explainDeterministic(anomaly, run.result);
    outcomeCode = "OK";
  } else {
    const syntheticDataAuthorized = await isSyntheticData(deps, run);
    const outcome = await deps.explainer.explainWithOutcome(context.sessionId, anomaly, run.result, { syntheticDataAuthorized });
    explanation = outcome.explanation;
    outcomeCode = explanation.fallbackReason ?? (AI_OK_CODES.has(outcome.code) ? "OK" : outcome.code);
  }

  const appended = await deps.audit.append(context.sessionId, auditRecord(context, outcomeCode));
  if (!appended.ok) return err(appended.error);
  return ok({
    runId: runId.value,
    runVersion: run.runVersion,
    anomalyId: anomalyId.value,
    explanation,
    source: explanation.source,
    ...(explanation.fallbackReason === undefined ? {} : { fallbackReason: explanation.fallbackReason }),
  });
}
