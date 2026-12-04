// Public entry point of @fiscalbridge/reconciliation-application.
// Use cases: sessions, imports, run creation, queries, decisions, export and explanations.
export const PACKAGE_NAME = "@fiscalbridge/reconciliation-application";

export type {
  AuditAppendErrorCode,
  AuditLogRepo,
  ClockPort,
  ExplanationPutErrorCode,
  ExplanationRepo,
  IdGeneratorPort,
  IdempotencyRepo,
  ImportInsertErrorCode,
  ImportInsertOptions,
  ImportInsertOutcome,
  ImportResultRepo,
  ManualDecisionRepo,
  PersistencePorts,
  ProviderCallReserveErrorCode,
  RunChange,
  RunCommitErrorCode,
  RunCreateErrorCode,
  RunCreation,
  RunRepo,
  SessionCreateErrorCode,
  SessionDeleteErrorCode,
  SessionDeletion,
  SessionRepo,
  SessionTouchErrorCode,
} from "./ports.js";

export {
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_SWEEP_BATCH_SIZE,
  createSession,
  deleteSessionData,
  reclaimIdleSession,
  sessionActorHash,
  sweepExpiredSessions,
  touchSession,
  type CreateSessionErrorCode,
  type DeleteSessionDataErrorCode,
  type ReclaimOptions,
  type ReclaimReport,
  type SessionTtlOptions,
  type SessionUseCaseDeps,
  type SweepOptions,
  type SweepReport,
  type TouchSessionErrorCode,
} from "./use-cases/session.js";

export {
  IMPORT_DEDUPLICATED,
  MAX_IMPORTS_PER_SESSION,
  importMovements,
  type ImportMovementsDeps,
  type ImportMovementsErrorCode,
  type ImportMovementsInput,
  type ImportMovementsOptions,
  type ImportMovementsOutput,
} from "./use-cases/import-movements.js";

export {
  MAX_RUNS_PER_SESSION,
  RUN_CREATION_REPLAYED,
  createRun,
  type CreateRunDeps,
  type CreateRunErrorCode,
  type CreateRunInput,
  type CreateRunOptions,
  type CreateRunOutput,
} from "./use-cases/create-run.js";

export {
  DECISION_REPLAYED,
  MATCH_RESTORED,
  MATCH_SUPERSEDED,
  approveMatch,
  rejectMatch,
  reverseMatch,
  type DecideMatchDeps,
  type DecideMatchErrorCode,
  type DecideMatchInput,
  type DecideMatchOutput,
} from "./use-cases/decide-match.js";

export {
  EXPORT_CONTENT_TYPES,
  EXPORT_FILE_SUFFIX,
  EXPORT_FORMATS,
  exportFileName,
  exportRun,
  type ExportFormat,
  type ExportRunDeps,
  type ExportRunErrorCode,
  type ExportRunInput,
  type ExportRunOutput,
} from "./use-cases/export-run.js";

export {
  requestExplanation,
  type RequestExplanationDeps,
  type RequestExplanationErrorCode,
  type RequestExplanationInput,
  type RequestExplanationOutput,
} from "./use-cases/request-explanation.js";

export { KeyedMutex } from "./use-cases/keyed-mutex.js";
export {
  FULL_BPS,
  amountSplit,
  countBps,
  countSplit,
  currencyIndicators,
  formatBps,
  type AmountSplit,
  type CountSplit,
  type CurrencyIndicators,
} from "./use-cases/dashboard-indicators.js";

export {
  AnomalyQuerySchema,
  MAX_PAGE,
  MAX_SEARCH_LENGTH,
  MOVEMENT_SORT_FIELDS,
  MatchQuerySchema,
  MovementQuerySchema,
  PAGE_SIZE,
  PendingMovementQuerySchema,
  SORT_DIRECTIONS,
  type AnomalyQuery,
  type MatchQuery,
  type MovementQuery,
  type MovementSortField,
  type PendingMovementQuery,
  type SortDirection,
} from "./use-cases/query-input.js";

export {
  BAR_FULL_BPS,
  getDashboard,
  getImport,
  getMatchDetail,
  getRun,
  listAnomalies,
  listMatches,
  listMovements,
  listPendingMovements,
  listRuns,
  type AmountView,
  type AnomalyCountView,
  type AnomalyMovementView,
  type AnomalyRow,
  type AnomalyTableView,
  type CurrencyDashboard,
  type CurrencyTimeline,
  type DashboardView,
  type DecisionView,
  type ImportCountsView,
  type ImportQueryErrorCode,
  type MatchDecisionKind,
  type MatchDetailErrorCode,
  type MatchDetailView,
  type MatchRow,
  type MatchTableView,
  type MovementDetail,
  type MovementRow,
  type MovementTableView,
  type Page,
  type PendingMovementsView,
  type QueryDeps,
  type ReversalEntry,
  type RunHeader,
  type RunListView,
  type RunQueryErrorCode,
  type RunRef,
  type StatusTotalView,
  type TableQueryErrorCode,
  type TimelinePoint,
} from "./use-cases/query-results.js";

/**
 * Deterministic test doubles (`FixedClock`, `SequentialIdGenerator`) for tests
 * and examples only. A namespace keeps them out of the main API surface while
 * respecting the single package entry point (no deep imports).
 */
export * as testing from "./testing/index.js";
