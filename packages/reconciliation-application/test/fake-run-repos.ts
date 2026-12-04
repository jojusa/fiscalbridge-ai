import {
  err,
  ok,
  type DemoSessionId,
  type IdempotencyRecord,
  type IdempotencyScope,
  type ManualDecision,
  type ReconciliationRun,
  type Result,
} from "@fiscalbridge/financial-contracts";
import type {
  IdempotencyRepo,
  ManualDecisionRepo,
  RunChange,
  RunCommitErrorCode,
  RunCreateErrorCode,
  RunCreation,
  RunRepo,
} from "../src/ports.js";
import type { FakeAuditLogRepo } from "./fake-import-repos.js";

/**
 * Minimal in-test RunRepo, IdempotencyRepo and ManualDecisionRepo that follow
 * the Port TSDoc (check order, all-or-nothing writes, session scoping). They
 * share one store because `RunRepo.create` and `commitChange` write runs,
 * idempotency records, decisions and audit records together. Audit records go
 * to the shared FakeAuditLogRepo. Not the In_Memory_Adapter, which this package
 * must not import.
 */
export class FakeRunStore {
  readonly runsBySession = new Map<DemoSessionId, Map<string, ReconciliationRun>>();
  readonly idempotencyBySession = new Map<DemoSessionId, Map<string, IdempotencyRecord>>();
  readonly decisionsByRun = new Map<string, ManualDecision[]>();
  /** Process-wide Max_Stored_Movements stand-in for `CAPACITY_EXCEEDED`. */
  maxStoredMovements = 500_000;
  /** Called at the start of `create`, to simulate a concurrent request. */
  beforeCreate: ((sessionId: DemoSessionId, creation: RunCreation) => void) | undefined;

  constructor(
    private readonly sessions: ReadonlySet<DemoSessionId>,
    private readonly audit: FakeAuditLogRepo,
  ) {}

  private storedMovements(): number {
    let total = 0;
    for (const runs of this.runsBySession.values()) {
      for (const run of runs.values()) total += run.bankImport.movements.length + run.ledgerImport.movements.length;
    }
    return total;
  }

  private static keyOf(scope: IdempotencyScope, idempotencyKey: string): string {
    return JSON.stringify(scope.operation === "create_run" ? [scope.operation, idempotencyKey] : [scope.operation, scope.runId, idempotencyKey]);
  }

  private static decisionKey(sessionId: DemoSessionId, runId: string): string {
    return JSON.stringify([sessionId, runId]);
  }

  /** Test seeding: replace a stored run (e.g. after applying a decision) without version checks. */
  replaceRun(sessionId: DemoSessionId, run: ReconciliationRun): void {
    this.runsBySession.get(sessionId)?.set(run.runId, structuredClone(run));
  }

  /** Test seeding: append Manual_Decisions to a run. */
  seedDecisions(sessionId: DemoSessionId, runId: string, decisions: readonly ManualDecision[]): void {
    const key = FakeRunStore.decisionKey(sessionId, runId);
    this.decisionsByRun.set(key, [...(this.decisionsByRun.get(key) ?? []), ...structuredClone([...decisions])]);
  }

  readonly runs: RunRepo = {
    get: (sessionId, runId) => {
      const run = this.runsBySession.get(sessionId)?.get(runId);
      return Promise.resolve(run === undefined ? undefined : structuredClone(run));
    },
    list: (sessionId) => {
      const runs = [...(this.runsBySession.get(sessionId)?.values() ?? [])].sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0),
      );
      return Promise.resolve(structuredClone(runs));
    },
    count: (sessionId) => Promise.resolve(this.runsBySession.get(sessionId)?.size ?? 0),
    create: (sessionId, creation): Promise<Result<void, RunCreateErrorCode>> => {
      this.beforeCreate?.(sessionId, creation);
      const { run, idempotency, auditRecords, maxRunsPerSession } = creation;
      if (
        run.runVersion !== 0 ||
        idempotency.scope.operation !== "create_run" ||
        idempotency.outcome.runId !== run.runId ||
        idempotency.outcome.runVersion !== 0
      ) {
        return Promise.resolve(err("RUN_CHANGE_INVALID"));
      }
      if (!this.sessions.has(sessionId)) return Promise.resolve(err("SESSION_NOT_FOUND"));
      const keys = this.idempotencyBySession.get(sessionId) ?? new Map<string, IdempotencyRecord>();
      const key = FakeRunStore.keyOf(idempotency.scope, idempotency.idempotencyKey);
      if (keys.has(key)) return Promise.resolve(err("IDEMPOTENCY_KEY_REUSED"));
      const runs = this.runsBySession.get(sessionId) ?? new Map<string, ReconciliationRun>();
      if (runs.has(run.runId)) return Promise.resolve(err("RUN_ID_EXISTS"));
      if (runs.size >= maxRunsPerSession) return Promise.resolve(err("SESSION_LIMIT_EXCEEDED"));
      const movements = run.bankImport.movements.length + run.ledgerImport.movements.length;
      if (this.storedMovements() + movements > this.maxStoredMovements) return Promise.resolve(err("CAPACITY_EXCEEDED"));
      runs.set(run.runId, structuredClone(run));
      keys.set(key, structuredClone(idempotency));
      this.runsBySession.set(sessionId, runs);
      this.idempotencyBySession.set(sessionId, keys);
      for (const record of auditRecords) void this.audit.append(sessionId, record);
      return Promise.resolve(ok(undefined));
    },
    commitChange: (sessionId, change: RunChange): Promise<Result<void, RunCommitErrorCode>> => {
      const { runId, expectedRunVersion, nextRun, decisions, idempotency } = change;
      if (
        nextRun.runId !== runId ||
        nextRun.runVersion !== expectedRunVersion + 1 ||
        decisions.some((decision) => decision.expectedRunVersion !== expectedRunVersion) ||
        idempotency.scope.operation !== "manual_decision" ||
        idempotency.scope.runId !== runId
      ) {
        return Promise.resolve(err("RUN_CHANGE_INVALID"));
      }
      const stored = this.runsBySession.get(sessionId)?.get(runId);
      if (stored === undefined) return Promise.resolve(err("RUN_NOT_FOUND"));
      if (stored.runVersion !== expectedRunVersion) return Promise.resolve(err("VERSION_CONFLICT"));
      const keys = this.idempotencyBySession.get(sessionId) ?? new Map<string, IdempotencyRecord>();
      const key = FakeRunStore.keyOf(idempotency.scope, idempotency.idempotencyKey);
      if (keys.has(key)) return Promise.resolve(err("IDEMPOTENCY_KEY_REUSED"));
      this.runsBySession.get(sessionId)?.set(runId, structuredClone(nextRun));
      keys.set(key, structuredClone(idempotency));
      this.idempotencyBySession.set(sessionId, keys);
      this.seedDecisions(sessionId, runId, decisions);
      for (const record of change.auditRecords) void this.audit.append(sessionId, record);
      return Promise.resolve(ok(undefined));
    },
  };

  readonly idempotency: IdempotencyRepo = {
    get: (sessionId, scope, idempotencyKey) => {
      const record = this.idempotencyBySession.get(sessionId)?.get(FakeRunStore.keyOf(scope, idempotencyKey));
      return Promise.resolve(record === undefined ? undefined : structuredClone(record));
    },
  };

  readonly decisions: ManualDecisionRepo = {
    list: (sessionId, runId) =>
      Promise.resolve(structuredClone(this.decisionsByRun.get(FakeRunStore.decisionKey(sessionId, runId)) ?? [])),
  };
}
