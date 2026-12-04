/**
 * Result query use cases (Requirements 11.2-11.6, 8.10, 9.4, 1.5, 14.2, 14.3;
 * design §3.6, §8).
 *
 * Read-only views of one Reconciliation_Run for the web screens. Every value a
 * screen shows is computed here, so React components do no Money arithmetic and
 * no status derivation (Requirement 1.5):
 *
 * - amounts are returned as `AmountView`: the exact Money (bigint Minor_Units)
 *   and its canonical decimal string (`formatMoney`), which the web formatter
 *   only groups for display;
 * - Movement_Status, Anomaly_Types, active Match IDs, Reversal state, allowed
 *   decisions, page counts and the timeline switch are precomputed.
 *
 * Scoping: every query needs the Demo_Session ID and reads through the
 * session-scoped RunRepo, so another session's run (or a malformed run ID)
 * gives `RUN_NOT_FOUND`, the same as a missing run (Requirement 14.3). Queries
 * are not audited operations (Requirement 16.1) and write nothing.
 *
 * Ordering is deterministic: every sort ends with source and Movement_ID (or
 * Match/Anomaly ID), compared by UTF-16 code units, never by locale. Amounts
 * are compared only within one currency; sorting by amount groups rows by
 * Currency_Code first (financial invariant 1).
 */
import {
  ANOMALY_TYPES,
  DemoSessionIdSchema,
  ImportIdSchema,
  MATCH_RULE_IDS,
  MOVEMENT_STATUSES,
  err,
  formatMoney,
  ok,
  parseDecimalString,
  validate,
  type Anomaly,
  type AnomalyType,
  type ConfidenceLevel,
  type CurrencyCode,
  type DemoSessionId,
  type Direction,
  type Evidence,
  type ImportRecord,
  type ManualDecision,
  type ManualDecisionKind,
  type Match,
  type MatchRuleId,
  type MatchStatus,
  type Money,
  type Movement,
  type MovementSource,
  type MovementStatus,
  type ReconciliationRate,
  type ReconciliationRun,
  type ReferenceMatchKind,
  type Result,
  type Scale,
} from "@fiscalbridge/financial-contracts";
import type { ImportResultRepo, ManualDecisionRepo, RunRepo } from "../ports.js";
import { cloneData } from "./clone.js";
import {
  AnomalyQuerySchema,
  MatchQuerySchema,
  MovementQuerySchema,
  PAGE_SIZE,
  PendingMovementQuerySchema,
  type AnomalyQuery,
  type MatchQuery,
  type MovementQuery,
  type MovementSortField,
  type PendingMovementQuery,
  type SortDirection,
} from "./query-input.js";

// ---------------------------------------------------------------- dependencies and errors

/** Ports needed by the query use cases. */
export interface QueryDeps {
  readonly runs: RunRepo;
  readonly decisions: ManualDecisionRepo;
}

export type RunQueryErrorCode = "SESSION_ID_INVALID" | "RUN_NOT_FOUND";
export type TableQueryErrorCode = RunQueryErrorCode | "QUERY_INVALID";
export type MatchDetailErrorCode = RunQueryErrorCode | "MATCH_NOT_FOUND";
export type ImportQueryErrorCode = "SESSION_ID_INVALID" | "IMPORT_NOT_FOUND";

/** Identifies one run of one Demo_Session. */
export interface RunRef {
  readonly sessionId: string;
  readonly runId: string;
}

// ---------------------------------------------------------------- views

/** Exact amount plus its canonical decimal string (`-12345.67`), ready for display grouping. */
export interface AmountView {
  readonly money: Money;
  readonly decimal: string;
}

export interface ImportCountsView {
  readonly totalRows: number;
  readonly acceptedRows: number;
  readonly rejectedRows: number;
  readonly warningCount: number;
}

/** Identification and version of a run. `runVersion` is the expected Run_Version for the next decision. */
export interface RunHeader {
  readonly runId: string;
  readonly accountScopeId: string;
  readonly createdAt: string;
  readonly runVersion: number;
  readonly engineVersion: number;
  readonly ruleConfigVersion: number;
  readonly bankImport: ImportCountsView;
  readonly ledgerImport: ImportCountsView;
}

export interface RunListView {
  /** Runs ordered by creation time, then Run ID. */
  readonly runs: readonly RunHeader[];
  /** Most recently created run, or `null` when the session has none (empty state, Requirement 11.5). */
  readonly latestRunId: string | null;
}

export interface StatusTotalView {
  readonly status: MovementStatus;
  readonly count: number;
  readonly total: AmountView;
}

export interface AnomalyCountView {
  readonly type: AnomalyType;
  readonly count: number;
}

/** Dashboard figures of one currency (Requirements 11.2, 11.3). Totals are sums of absolute Signed_Amounts. */
export interface CurrencyDashboard {
  readonly currency: CurrencyCode;
  readonly scale: Scale;
  readonly bankCount: number;
  readonly bankTotal: AmountView;
  readonly ledgerCount: number;
  readonly ledgerTotal: AmountView;
  readonly reconciledAmount: AmountView;
  readonly pendingAmount: AmountView;
  /** Percentage with one decimal place, or `"N/A"` when the currency has no bank movements. */
  readonly reconciliationRate: ReconciliationRate;
  /** One entry per Anomaly_Type, in the contract order. */
  readonly anomalyCounts: readonly AnomalyCountView[];
  readonly bankByStatus: readonly StatusTotalView[];
  readonly ledgerByStatus: readonly StatusTotalView[];
}

/** Basis points of a full bar (100 %). */
export const BAR_FULL_BPS = 10_000;

/** Reconciled and pending bank amounts of one date (Requirement 11.4). */
export interface TimelinePoint {
  readonly date: string;
  readonly reconciled: AmountView;
  readonly reconciledCount: number;
  readonly pending: AmountView;
  readonly pendingCount: number;
  /**
   * Bar lengths for the timeline chart, in basis points (0 to 10,000) of the
   * currency's largest daily total (reconciled + pending). Computed here with
   * bigint integer division (rounded down), so the UI draws bars without any
   * Money arithmetic (Requirement 1.5). Both are 0 when the currency has no
   * bank amount on any date. `reconciledBarBps + pendingBarBps ≤ 10,000`.
   */
  readonly reconciledBarBps: number;
  readonly pendingBarBps: number;
}

export interface CurrencyTimeline {
  readonly currency: CurrencyCode;
  /** One point per date with a movement of this currency, ascending. */
  readonly points: readonly TimelinePoint[];
}

export interface DashboardView {
  readonly run: RunHeader;
  /** Ordered by Currency_Code. */
  readonly currencies: readonly CurrencyDashboard[];
  /** True when the run data spans two or more distinct dates (Requirement 11.4). */
  readonly showTimeline: boolean;
  /** Ordered by Currency_Code; present even when `showTimeline` is false. */
  readonly timeline: readonly CurrencyTimeline[];
}

/** One row of the movement table (Requirement 11.6). */
export interface MovementRow {
  readonly source: MovementSource;
  readonly movementId: string;
  readonly externalId?: string;
  readonly accountScopeId: string;
  readonly date: string;
  readonly signedAmount: AmountView;
  readonly direction: Direction;
  readonly originalAmountText: string;
  readonly originalReference: string;
  readonly normalizedReference: string;
  readonly description: string;
  readonly status: MovementStatus;
  /** Distinct Anomaly_Types involving the movement, in contract order. */
  readonly anomalyTypes: readonly AnomalyType[];
  /** Matches with Auto_Reconciled, Manually_Reconciled or Pending_Review status involving the movement. */
  readonly activeMatchIds: readonly string[];
  /** Reversed Matches involving the movement. */
  readonly reversedMatchIds: readonly string[];
  /** Pending_Review or Unmatched now, after belonging to a Reversed Match (Requirement 8.10). */
  readonly freedByReversal: boolean;
}

/** A movement with every stored value, for the match detail screen (Requirement 9.4). */
export interface MovementDetail extends MovementRow {
  readonly originalValues: Readonly<Record<string, string>>;
  readonly sourceRowNumber: number;
}

export interface Page<Row> {
  readonly rows: readonly Row[];
  /** 1-based page number as requested; beyond the last page `rows` is empty. */
  readonly page: number;
  readonly pageSize: number;
  /** Rows matching the filters, over all pages. */
  readonly totalRows: number;
  /** `ceil(totalRows / pageSize)`; 0 when nothing matches. */
  readonly totalPages: number;
}

export interface MovementTableView {
  readonly run: RunHeader;
  readonly page: Page<MovementRow>;
}

/** One reverse Manual_Decision with the movements it freed. */
export interface ReversalEntry {
  readonly matchId: string;
  readonly ruleId: MatchRuleId;
  readonly bankMovementId: string;
  readonly ledgerMovementId: string;
  readonly reason: string;
  readonly actor: string;
  readonly timestamp: string;
  /** Run_Version after the Reversal. */
  readonly runVersion: number;
}

export interface PendingMovementsView {
  readonly run: RunHeader;
  /** Pending_Review and Unmatched movements. */
  readonly page: Page<MovementRow>;
  /** Every Reversal of the run, in commit order (Requirement 8.10). */
  readonly reversalHistory: readonly ReversalEntry[];
  /**
   * Every movement now Pending_Review or Unmatched after belonging to a
   * Reversed Match (`freedByReversal`), ignoring the table filters and pages,
   * ordered by source then Movement_ID. At most two per Reversed Match.
   */
  readonly freedMovements: readonly MovementRow[];
}

/** One Manual_Decision of a Match, without its Idempotency_Key. */
export interface DecisionView {
  readonly kind: ManualDecisionKind;
  readonly reason: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly expectedRunVersion: number;
  /** Run_Version produced by the decision. */
  readonly runVersion: number;
}

export type MatchDecisionKind = "approve" | "reject" | "reverse";

export interface MatchDetailView {
  readonly run: RunHeader;
  readonly matchId: string;
  readonly ruleId: MatchRuleId;
  readonly status: MatchStatus;
  readonly confidenceLevel: ConfidenceLevel;
  readonly supersededBy?: string;
  readonly evidence: Evidence;
  readonly bank: MovementDetail;
  readonly ledger: MovementDetail;
  /** Bank Signed_Amount minus ledger Signed_Amount; absent when the currencies differ. */
  readonly amountDifference?: AmountView;
  readonly dateDifferenceDays?: number;
  readonly referenceMatchKind?: ReferenceMatchKind;
  /** Anomalies involving either movement, ordered by Anomaly_Type then ID. */
  readonly anomalies: readonly { readonly anomalyId: string; readonly type: AnomalyType }[];
  /** Decisions on this Match in commit order, Reversals included (Requirement 9.4). */
  readonly decisions: readonly DecisionView[];
  /** Decisions the Match_Status allows (Requirement 8.2); approval can still fail if a movement is reconciled elsewhere. */
  readonly allowedDecisions: readonly MatchDecisionKind[];
}

export interface MatchRow {
  readonly matchId: string;
  readonly ruleId: MatchRuleId;
  readonly status: MatchStatus;
  readonly confidenceLevel: ConfidenceLevel;
  readonly bankMovementId: string;
  readonly ledgerMovementId: string;
  readonly bankDate: string;
  readonly ledgerDate: string;
  readonly bankAmount: AmountView;
  readonly ledgerAmount: AmountView;
  readonly amountDifference?: AmountView;
  readonly dateDifferenceDays?: number;
  readonly allowedDecisions: readonly MatchDecisionKind[];
}

export interface MatchTableView {
  readonly run: RunHeader;
  /** Ordered by rule priority (R1 → R4, MANUAL), then Match ID. */
  readonly page: Page<MatchRow>;
}

export interface AnomalyMovementView {
  readonly movementId: string;
  readonly source: MovementSource;
  readonly date: string;
  readonly signedAmount: AmountView;
  readonly status: MovementStatus;
}

export interface AnomalyRow {
  readonly anomalyId: string;
  readonly type: AnomalyType;
  readonly ruleId: string;
  readonly confidenceLevel: ConfidenceLevel;
  readonly movements: readonly AnomalyMovementView[];
  readonly amountDifference?: AmountView;
  readonly dateDifferenceDays?: number;
  /** Total candidate count of an Ambiguous_Match before truncation (Requirement 6.19). */
  readonly candidateTotal?: number;
  /**
   * Matches (any Match_Status) that involve at least one movement of the
   * anomaly, ordered by rule priority (R1 → R4, MANUAL), then Match ID. Empty
   * for anomalies without a Match, such as Unmatched_Bank_Movement. Lets the
   * anomaly center link to the match detail screen without deriving anything.
   */
  readonly relatedMatchIds: readonly string[];
}

export interface AnomalyTableView {
  readonly run: RunHeader;
  /** Anomalies of the whole run per Anomaly_Type (ignoring the type filter), one entry per type in contract order. */
  readonly typeCounts: readonly AnomalyCountView[];
  /** Ordered by Anomaly_Type (contract order), then Anomaly ID. */
  readonly page: Page<AnomalyRow>;
}

// ---------------------------------------------------------------- helpers

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBigint(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function amountView(money: Money): AmountView {
  return { money: { minorUnits: money.minorUnits, currency: money.currency, scale: money.scale }, decimal: formatMoney(money) };
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

const STATUS_ORDER: ReadonlyMap<MovementStatus, number> = new Map(MOVEMENT_STATUSES.map((status, index) => [status, index]));
const ANOMALY_ORDER: ReadonlyMap<AnomalyType, number> = new Map(ANOMALY_TYPES.map((type, index) => [type, index]));
const RULE_ORDER: ReadonlyMap<MatchRuleId, number> = new Map(MATCH_RULE_IDS.map((rule, index) => [rule, index]));
const ACTIVE_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set(["Auto_Reconciled", "Manually_Reconciled", "Pending_Review"]);
const PENDING_STATUSES: readonly MovementStatus[] = ["Pending_Review", "Unmatched"];

function allowedDecisions(status: MatchStatus): readonly MatchDecisionKind[] {
  switch (status) {
    case "Pending_Review":
      return ["approve", "reject"];
    case "Auto_Reconciled":
    case "Manually_Reconciled":
      return ["reverse"];
    default:
      return [];
  }
}

function header(run: ReconciliationRun): RunHeader {
  const counts = (importResult: ReconciliationRun["bankImport"]): ImportCountsView => ({
    totalRows: importResult.totalRows,
    acceptedRows: importResult.acceptedRows,
    rejectedRows: importResult.rejectedRows,
    warningCount: importResult.warnings.length,
  });
  return {
    runId: run.runId,
    accountScopeId: run.accountScopeId,
    createdAt: run.createdAt,
    runVersion: run.runVersion,
    engineVersion: run.engineVersion,
    ruleConfigVersion: run.result.ruleConfigVersion,
    bankImport: counts(run.bankImport),
    ledgerImport: counts(run.ledgerImport),
  };
}

function paginate<Row>(rows: readonly Row[], page: number): Page<Row> {
  const start = (page - 1) * PAGE_SIZE;
  return {
    rows: rows.slice(start, start + PAGE_SIZE),
    page,
    pageSize: PAGE_SIZE,
    totalRows: rows.length,
    totalPages: Math.ceil(rows.length / PAGE_SIZE),
  };
}

async function loadRun(runs: RunRepo, ref: RunRef): Promise<Result<{ sessionId: DemoSessionId; run: ReconciliationRun }, RunQueryErrorCode>> {
  const session = validate(DemoSessionIdSchema, ref.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  // A malformed Run ID cannot name a stored run; the repository simply finds nothing.
  const run = typeof ref.runId === "string" ? await runs.get(session.value, ref.runId) : undefined;
  return run === undefined ? err("RUN_NOT_FOUND") : ok({ sessionId: session.value, run });
}

interface IndexedMovement {
  readonly source: MovementSource;
  readonly movement: Movement;
}

/** Per-run lookups shared by the views. Built in O(movements + matches + anomalies). */
interface RunIndex {
  readonly run: ReconciliationRun;
  readonly movements: ReadonlyMap<string, IndexedMovement>;
  readonly anomalyTypes: ReadonlyMap<string, ReadonlySet<AnomalyType>>;
  readonly anomaliesByMovement: ReadonlyMap<string, readonly Anomaly[]>;
  readonly activeMatchIds: ReadonlyMap<string, readonly string[]>;
  readonly reversedMatchIds: ReadonlyMap<string, readonly string[]>;
  readonly matches: ReadonlyMap<string, Match>;
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function indexRun(run: ReconciliationRun): RunIndex {
  const movements = new Map<string, IndexedMovement>();
  for (const movement of run.bankImport.movements) movements.set(movement.movementId, { source: "bank", movement });
  for (const movement of run.ledgerImport.movements) movements.set(movement.movementId, { source: "ledger", movement });

  const anomalyTypes = new Map<string, Set<AnomalyType>>();
  const anomaliesByMovement = new Map<string, Anomaly[]>();
  for (const anomaly of run.result.anomalies) {
    for (const id of new Set(anomaly.movementIds)) {
      push(anomaliesByMovement, id, anomaly);
      const types = anomalyTypes.get(id);
      if (types === undefined) anomalyTypes.set(id, new Set([anomaly.type]));
      else types.add(anomaly.type);
    }
  }

  const activeMatchIds = new Map<string, string[]>();
  const reversedMatchIds = new Map<string, string[]>();
  const matches = new Map<string, Match>();
  for (const match of run.result.matches) {
    matches.set(match.matchId, match);
    const target = ACTIVE_MATCH_STATUSES.has(match.status) ? activeMatchIds : match.status === "Reversed" ? reversedMatchIds : undefined;
    if (target === undefined) continue;
    push(target, match.bankMovementId, match.matchId);
    push(target, match.ledgerMovementId, match.matchId);
  }
  return { run, movements, anomalyTypes, anomaliesByMovement, activeMatchIds, reversedMatchIds, matches };
}

function statusOf(index: RunIndex, movementId: string): MovementStatus {
  return index.run.result.movementStatus[movementId] ?? "Unmatched";
}

function movementRow(index: RunIndex, entry: IndexedMovement): MovementRow {
  const { movement, source } = entry;
  const status = statusOf(index, movement.movementId);
  const types = [...(index.anomalyTypes.get(movement.movementId) ?? [])].sort(
    (a, b) => (ANOMALY_ORDER.get(a) ?? 0) - (ANOMALY_ORDER.get(b) ?? 0),
  );
  const reversed = [...(index.reversedMatchIds.get(movement.movementId) ?? [])].sort(compareText);
  return {
    source,
    movementId: movement.movementId,
    ...(movement.externalId === undefined ? {} : { externalId: movement.externalId }),
    accountScopeId: movement.accountScopeId,
    date: movement.date,
    signedAmount: amountView(movement.signedAmount),
    direction: movement.direction,
    originalAmountText: movement.originalAmountText,
    originalReference: movement.originalReference,
    normalizedReference: movement.normalizedReference,
    description: movement.description,
    status,
    anomalyTypes: types,
    activeMatchIds: [...(index.activeMatchIds.get(movement.movementId) ?? [])].sort(compareText),
    reversedMatchIds: reversed,
    freedByReversal: reversed.length > 0 && PENDING_STATUSES.includes(status),
  };
}

function movementDetail(index: RunIndex, entry: IndexedMovement): MovementDetail {
  return {
    ...movementRow(index, entry),
    originalValues: { ...entry.movement.originalValues },
    sourceRowNumber: entry.movement.sourceRowNumber,
  };
}

// ---------------------------------------------------------------- movement filtering and sorting

interface MovementFilter {
  readonly search?: string | undefined;
  readonly statuses?: readonly MovementStatus[] | undefined;
  readonly anomalyTypes?: readonly AnomalyType[] | undefined;
  readonly source?: MovementSource | undefined;
  readonly direction?: Direction | undefined;
  readonly currency?: CurrencyCode | undefined;
  readonly dateFrom?: string | undefined;
  readonly dateTo?: string | undefined;
  readonly amountMin?: string | undefined;
  readonly amountMax?: string | undefined;
  readonly sortBy: MovementSortField;
  readonly sortDirection: SortDirection;
  readonly page: number;
}

/**
 * Converts an amount bound (major units) to Minor_Units at `scale`, exactly.
 * A bound with more fractional digits than the Scale selects the same amounts
 * as the bound itself: the lower bound rounds up and the upper bound rounds
 * down to the nearest representable amount (`amountMin` 0.005 at Scale 2 means
 * at least 0.01; `amountMax` 0.005 means at most 0.00).
 */
function boundMinorUnits(text: string, scale: Scale, kind: "min" | "max"): bigint {
  const [integerPart = "0", fractionPart = ""] = text.split(".");
  const kept = fractionPart.slice(0, scale);
  // Fixed pattern on schema-validated ASCII digits; no user text becomes a regular expression.
  const droppedNonZero = /[1-9]/.test(fractionPart.slice(scale));
  const parsed = parseDecimalString(kept === "" ? integerPart : `${integerPart}.${kept}`, scale);
  // The schema grammar guarantees a parseable plain decimal of at most 40 characters.
  if (!parsed.ok) throw new TypeError("Amount bound must be a validated decimal");
  return kind === "min" && droppedNonZero ? parsed.value + 1n : parsed.value;
}

function compareMovements(field: MovementSortField, a: IndexedMovement, b: IndexedMovement, index: RunIndex): number {
  switch (field) {
    case "date":
      return compareText(a.movement.date, b.movement.date);
    case "amount":
      return (
        compareText(a.movement.signedAmount.currency, b.movement.signedAmount.currency) ||
        compareBigint(a.movement.signedAmount.minorUnits, b.movement.signedAmount.minorUnits)
      );
    case "movementId":
      return compareText(a.movement.movementId, b.movement.movementId);
    case "reference":
      return compareText(a.movement.originalReference, b.movement.originalReference);
    case "description":
      return compareText(a.movement.description, b.movement.description);
    case "status":
      return (STATUS_ORDER.get(statusOf(index, a.movement.movementId)) ?? 0) - (STATUS_ORDER.get(statusOf(index, b.movement.movementId)) ?? 0);
    case "source":
      return compareText(a.source, b.source);
  }
}

function searchable(movement: Movement): readonly string[] {
  return [movement.movementId, movement.externalId ?? "", movement.originalReference, movement.normalizedReference, movement.description];
}

function filterMovements(index: RunIndex, filter: MovementFilter): IndexedMovement[] {
  const needle = filter.search === undefined || filter.search === "" ? undefined : filter.search.toLowerCase();
  const statuses = filter.statuses === undefined ? undefined : new Set(filter.statuses);
  const anomalyTypes = filter.anomalyTypes === undefined ? undefined : new Set(filter.anomalyTypes);
  const selected: IndexedMovement[] = [];
  let scale: Scale | undefined;
  let amountMin: bigint | undefined;
  let amountMax: bigint | undefined;

  for (const entry of index.movements.values()) {
    const { movement } = entry;
    if (filter.source !== undefined && entry.source !== filter.source) continue;
    if (filter.direction !== undefined && movement.direction !== filter.direction) continue;
    if (filter.currency !== undefined && movement.signedAmount.currency !== filter.currency) continue;
    if (filter.dateFrom !== undefined && movement.date < filter.dateFrom) continue;
    if (filter.dateTo !== undefined && movement.date > filter.dateTo) continue;
    if (statuses !== undefined && !statuses.has(statusOf(index, movement.movementId))) continue;
    if (anomalyTypes !== undefined) {
      const types = index.anomalyTypes.get(movement.movementId);
      if (types === undefined || ![...types].some((type) => anomalyTypes.has(type))) continue;
    }
    if (filter.amountMin !== undefined || filter.amountMax !== undefined) {
      // The currency filter is mandatory with an amount range, so one Scale applies.
      if (scale === undefined) {
        scale = movement.signedAmount.scale;
        if (filter.amountMin !== undefined) amountMin = boundMinorUnits(filter.amountMin, scale, "min");
        if (filter.amountMax !== undefined) amountMax = boundMinorUnits(filter.amountMax, scale, "max");
      }
      const magnitude = absolute(movement.signedAmount.minorUnits);
      if (amountMin !== undefined && magnitude < amountMin) continue;
      if (amountMax !== undefined && magnitude > amountMax) continue;
    }
    if (needle !== undefined && !searchable(movement).some((text) => text.toLowerCase().includes(needle))) continue;
    selected.push(entry);
  }

  const sign = filter.sortDirection === "desc" ? -1 : 1;
  return selected.sort(
    (a, b) =>
      sign * compareMovements(filter.sortBy, a, b, index) ||
      compareText(a.source, b.source) ||
      compareText(a.movement.movementId, b.movement.movementId),
  );
}

function movementPage(index: RunIndex, filter: MovementFilter): Page<MovementRow> {
  const sorted = filterMovements(index, filter);
  const page = paginate(sorted, filter.page);
  return { ...page, rows: page.rows.map((entry) => movementRow(index, entry)) };
}

// ---------------------------------------------------------------- dashboard

function statusTotals(totals: Readonly<Record<string, { count: number; total: Money }>>, zero: Money): StatusTotalView[] {
  return MOVEMENT_STATUSES.map((status) => {
    const entry = totals[status];
    return { status, count: entry?.count ?? 0, total: amountView(entry?.total ?? zero) };
  });
}

/**
 * `part / whole` in basis points, rounded down, with bigint arithmetic. The
 * result is at most BAR_FULL_BPS, so converting it to a number is exact; it is
 * a bar length, never an amount.
 */
function barBps(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 0;
  return Number((part * BigInt(BAR_FULL_BPS)) / whole);
}

function timelineOf(run: ReconciliationRun): { showTimeline: boolean; timeline: CurrencyTimeline[] } {
  interface Bucket {
    reconciled: bigint;
    reconciledCount: number;
    pending: bigint;
    pendingCount: number;
  }
  const allDates = new Set<string>();
  const perCurrency = new Map<CurrencyCode, { scale: Scale; dates: Map<string, Bucket> }>();
  const bucketOf = (movement: Movement): Bucket => {
    const { currency, scale } = movement.signedAmount;
    let entry = perCurrency.get(currency);
    if (entry === undefined) {
      entry = { scale, dates: new Map() };
      perCurrency.set(currency, entry);
    }
    let bucket = entry.dates.get(movement.date);
    if (bucket === undefined) {
      bucket = { reconciled: 0n, reconciledCount: 0, pending: 0n, pendingCount: 0 };
      entry.dates.set(movement.date, bucket);
    }
    return bucket;
  };

  for (const movement of run.ledgerImport.movements) {
    allDates.add(movement.date);
    bucketOf(movement);
  }
  for (const movement of run.bankImport.movements) {
    allDates.add(movement.date);
    const bucket = bucketOf(movement);
    const status = run.result.movementStatus[movement.movementId] ?? "Unmatched";
    const magnitude = absolute(movement.signedAmount.minorUnits);
    // Requirement 11.3: reconciled = Auto/Manually_Reconciled bank movements; pending = Pending_Review/Unmatched.
    if (status === "Auto_Reconciled" || status === "Manually_Reconciled") {
      bucket.reconciled += magnitude;
      bucket.reconciledCount += 1;
    } else {
      bucket.pending += magnitude;
      bucket.pendingCount += 1;
    }
  }

  const timeline = [...perCurrency.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([currency, { scale, dates }]): CurrencyTimeline => {
      let largest = 0n;
      for (const bucket of dates.values()) {
        const total = bucket.reconciled + bucket.pending;
        if (total > largest) largest = total;
      }
      return {
        currency,
        points: [...dates.entries()]
          .sort(([a], [b]) => compareText(a, b))
          .map(([date, bucket]) => ({
            date,
            reconciled: amountView({ minorUnits: bucket.reconciled, currency, scale }),
            reconciledCount: bucket.reconciledCount,
            pending: amountView({ minorUnits: bucket.pending, currency, scale }),
            pendingCount: bucket.pendingCount,
            reconciledBarBps: barBps(bucket.reconciled, largest),
            pendingBarBps: barBps(bucket.pending, largest),
          })),
      };
    });
  return { showTimeline: allDates.size >= 2, timeline };
}

// ---------------------------------------------------------------- use cases

/**
 * A stored Import_Result of the Demo_Session (`GET /api/imports/:id`). A
 * malformed import ID, a missing import and another session's import all give
 * `IMPORT_NOT_FOUND` (Requirement 14.3).
 */
export async function getImport(
  deps: { readonly imports: ImportResultRepo },
  input: { readonly sessionId: string; readonly importId: string },
): Promise<Result<ImportRecord, ImportQueryErrorCode>> {
  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const importId = validate(ImportIdSchema, input.importId);
  if (!importId.ok) return err("IMPORT_NOT_FOUND");
  const record = await deps.imports.get(session.value, importId.value);
  return record === undefined ? err("IMPORT_NOT_FOUND") : ok(cloneData(record));
}

/**
 * The stored Reconciliation_Run (immutable import copies, Rule_Config and the
 * current Reconciliation_Result with its summary) for `GET /api/runs/:id`.
 */
export async function getRun(deps: Pick<QueryDeps, "runs">, ref: RunRef): Promise<Result<ReconciliationRun, RunQueryErrorCode>> {
  const loaded = await loadRun(deps.runs, ref);
  return loaded.ok ? ok(cloneData(loaded.value.run)) : loaded;
}

/** Runs of a Demo_Session and the latest one (empty state when none, Requirement 11.5). */
export async function listRuns(
  deps: Pick<QueryDeps, "runs">,
  input: { readonly sessionId: string },
): Promise<Result<RunListView, "SESSION_ID_INVALID">> {
  const session = validate(DemoSessionIdSchema, input.sessionId);
  if (!session.ok) return err("SESSION_ID_INVALID");
  const runs = (await deps.runs.list(session.value)).map(header);
  return ok({ runs, latestRunId: runs.at(-1)?.runId ?? null });
}

/**
 * Executive dashboard of a run (Requirements 11.2-11.4): per-currency counts,
 * totals, reconciled and pending amounts, reconciliation rate and anomaly
 * counts from the run's summary (recomputed by every decision), plus the
 * per-date timeline of reconciled and pending bank amounts.
 */
export async function getDashboard(deps: Pick<QueryDeps, "runs">, ref: RunRef): Promise<Result<DashboardView, RunQueryErrorCode>> {
  const loaded = await loadRun(deps.runs, ref);
  if (!loaded.ok) return loaded;
  const { run } = loaded.value;
  const currencies = Object.entries(run.result.summaryByCurrency)
    .sort(([a], [b]) => compareText(a, b))
    .map(([currency, summary]): CurrencyDashboard => {
      const scale = summary.bankTotal.scale;
      const zero: Money = { minorUnits: 0n, currency, scale };
      return {
        currency,
        scale,
        bankCount: summary.bankCount,
        bankTotal: amountView(summary.bankTotal),
        ledgerCount: summary.ledgerCount,
        ledgerTotal: amountView(summary.ledgerTotal),
        reconciledAmount: amountView(summary.reconciledAmount),
        pendingAmount: amountView(summary.pendingAmount),
        reconciliationRate: summary.reconciliationRate,
        anomalyCounts: ANOMALY_TYPES.map((type) => ({ type, count: summary.anomalyCounts[type] })),
        bankByStatus: statusTotals(summary.bankByStatus, zero),
        ledgerByStatus: statusTotals(summary.ledgerByStatus, zero),
      };
    });
  return ok({ run: header(run), currencies, ...timelineOf(run) });
}

/**
 * Movement table (Requirement 11.6): text search over Movement_ID, External_ID,
 * reference and description; filters by Movement_Status, Anomaly_Type, source,
 * Direction, currency, date range and absolute amount range; sorting; 50-row pages.
 */
export async function listMovements(
  deps: Pick<QueryDeps, "runs">,
  input: RunRef & { readonly query?: MovementQuery },
): Promise<Result<MovementTableView, TableQueryErrorCode>> {
  const query = validate(MovementQuerySchema, input.query ?? {});
  if (!query.ok) return err("QUERY_INVALID");
  const loaded = await loadRun(deps.runs, input);
  if (!loaded.ok) return loaded;
  const index = indexRun(loaded.value.run);
  return ok({ run: header(index.run), page: movementPage(index, query.value) });
}

function decisionRunVersion(decision: ManualDecision): number {
  return decision.expectedRunVersion + 1;
}

function reversalHistory(index: RunIndex, decisions: readonly ManualDecision[]): ReversalEntry[] {
  const entries: ReversalEntry[] = [];
  for (const decision of decisions) {
    if (decision.kind !== "reverse" || decision.matchId === undefined) continue;
    const match = index.matches.get(decision.matchId);
    if (match === undefined) {
      throw new TypeError("ManualDecisionRepo returned a reverse decision for a Match absent from the run");
    }
    entries.push({
      matchId: match.matchId,
      ruleId: match.ruleId,
      bankMovementId: match.bankMovementId,
      ledgerMovementId: match.ledgerMovementId,
      reason: decision.reason,
      actor: decision.actor,
      timestamp: decision.timestamp,
      runVersion: decisionRunVersion(decision),
    });
  }
  return entries;
}

function freedMovements(index: RunIndex): MovementRow[] {
  const rows: MovementRow[] = [];
  for (const movementId of index.reversedMatchIds.keys()) {
    const entry = index.movements.get(movementId);
    if (entry === undefined) continue;
    const row = movementRow(index, entry);
    if (row.freedByReversal) rows.push(row);
  }
  return rows.sort((a, b) => compareText(a.source, b.source) || compareText(a.movementId, b.movementId));
}

/**
 * Pending movements screen (Requirement 8.10): Pending_Review and Unmatched
 * movements with the movement table filters, each row flagged when a Reversal
 * freed it, plus the run's Reversal history.
 */
export async function listPendingMovements(
  deps: QueryDeps,
  input: RunRef & { readonly query?: PendingMovementQuery },
): Promise<Result<PendingMovementsView, TableQueryErrorCode>> {
  const query = validate(PendingMovementQuerySchema, input.query ?? {});
  if (!query.ok) return err("QUERY_INVALID");
  const loaded = await loadRun(deps.runs, input);
  if (!loaded.ok) return loaded;
  const index = indexRun(loaded.value.run);
  const decisions = await deps.decisions.list(loaded.value.sessionId, index.run.runId);
  return ok({
    run: header(index.run),
    page: movementPage(index, { ...query.value, statuses: PENDING_STATUSES }),
    reversalHistory: reversalHistory(index, decisions),
    freedMovements: freedMovements(index),
  });
}

function referenceMatchKindOf(evidence: Evidence): ReferenceMatchKind | undefined {
  const kind = evidence.comparedFields["referenceMatchKind"];
  return kind === "Exact" || kind === "Normalized" ? kind : undefined;
}

/**
 * Match detail (Requirement 9.4): both movements with Original_Values and
 * normalized values, rule, Evidence, Amount_Difference, Date_Difference_Days,
 * Reference_Match_Kind, Confidence_Level, Match_Status, related anomalies and
 * the Manual_Decision history including Reversals.
 */
export async function getMatchDetail(
  deps: QueryDeps,
  input: RunRef & { readonly matchId: string },
): Promise<Result<MatchDetailView, MatchDetailErrorCode>> {
  const loaded = await loadRun(deps.runs, input);
  if (!loaded.ok) return loaded;
  const index = indexRun(loaded.value.run);
  const match = index.matches.get(input.matchId);
  if (match === undefined) return err("MATCH_NOT_FOUND");
  const bank = index.movements.get(match.bankMovementId);
  const ledger = index.movements.get(match.ledgerMovementId);
  if (bank === undefined || ledger === undefined) {
    throw new TypeError("Stored run has a Match whose movements are not in its imports");
  }

  const anomalies = new Map<string, Anomaly>();
  for (const id of [match.bankMovementId, match.ledgerMovementId]) {
    for (const anomaly of index.anomaliesByMovement.get(id) ?? []) anomalies.set(anomaly.anomalyId, anomaly);
  }
  const decisions = (await deps.decisions.list(loaded.value.sessionId, index.run.runId))
    .filter((decision) => decision.matchId === match.matchId)
    .map(
      (decision): DecisionView => ({
        kind: decision.kind,
        reason: decision.reason,
        actor: decision.actor,
        timestamp: decision.timestamp,
        expectedRunVersion: decision.expectedRunVersion,
        runVersion: decisionRunVersion(decision),
      }),
    );
  const kind = referenceMatchKindOf(match.evidence);
  return ok({
    run: header(index.run),
    matchId: match.matchId,
    ruleId: match.ruleId,
    status: match.status,
    confidenceLevel: match.confidenceLevel,
    ...(match.supersededBy === undefined ? {} : { supersededBy: match.supersededBy }),
    evidence: cloneData(match.evidence),
    bank: movementDetail(index, bank),
    ledger: movementDetail(index, ledger),
    ...(match.evidence.amountDifference === undefined ? {} : { amountDifference: amountView(match.evidence.amountDifference) }),
    ...(match.evidence.dateDifferenceDays === undefined ? {} : { dateDifferenceDays: match.evidence.dateDifferenceDays }),
    ...(kind === undefined ? {} : { referenceMatchKind: kind }),
    anomalies: [...anomalies.values()]
      .sort((a, b) => (ANOMALY_ORDER.get(a.type) ?? 0) - (ANOMALY_ORDER.get(b.type) ?? 0) || compareText(a.anomalyId, b.anomalyId))
      .map((anomaly) => ({ anomalyId: anomaly.anomalyId, type: anomaly.type })),
    decisions,
    allowedDecisions: allowedDecisions(match.status),
  });
}

/** Match list for the reconciled transactions and manual review screens, filtered by Match_Status and rule. */
export async function listMatches(
  deps: Pick<QueryDeps, "runs">,
  input: RunRef & { readonly query?: MatchQuery },
): Promise<Result<MatchTableView, TableQueryErrorCode>> {
  const query = validate(MatchQuerySchema, input.query ?? {});
  if (!query.ok) return err("QUERY_INVALID");
  const loaded = await loadRun(deps.runs, input);
  if (!loaded.ok) return loaded;
  const index = indexRun(loaded.value.run);
  const statuses = query.value.statuses === undefined ? undefined : new Set(query.value.statuses);
  const rules = query.value.ruleIds === undefined ? undefined : new Set(query.value.ruleIds);
  const selected = index.run.result.matches
    .filter((match) => (statuses === undefined || statuses.has(match.status)) && (rules === undefined || rules.has(match.ruleId)))
    .sort((a, b) => (RULE_ORDER.get(a.ruleId) ?? 0) - (RULE_ORDER.get(b.ruleId) ?? 0) || compareText(a.matchId, b.matchId));
  const page = paginate(selected, query.value.page);
  const rows = page.rows.map((match): MatchRow => {
    const bank = index.movements.get(match.bankMovementId)?.movement;
    const ledger = index.movements.get(match.ledgerMovementId)?.movement;
    if (bank === undefined || ledger === undefined) {
      throw new TypeError("Stored run has a Match whose movements are not in its imports");
    }
    return {
      matchId: match.matchId,
      ruleId: match.ruleId,
      status: match.status,
      confidenceLevel: match.confidenceLevel,
      bankMovementId: bank.movementId,
      ledgerMovementId: ledger.movementId,
      bankDate: bank.date,
      ledgerDate: ledger.date,
      bankAmount: amountView(bank.signedAmount),
      ledgerAmount: amountView(ledger.signedAmount),
      ...(match.evidence.amountDifference === undefined ? {} : { amountDifference: amountView(match.evidence.amountDifference) }),
      ...(match.evidence.dateDifferenceDays === undefined ? {} : { dateDifferenceDays: match.evidence.dateDifferenceDays }),
      allowedDecisions: allowedDecisions(match.status),
    };
  });
  return ok({ run: header(index.run), page: { ...page, rows } });
}

/** Anomaly center: anomalies filtered by Anomaly_Type, with their movements' key values. */
export async function listAnomalies(
  deps: Pick<QueryDeps, "runs">,
  input: RunRef & { readonly query?: AnomalyQuery },
): Promise<Result<AnomalyTableView, TableQueryErrorCode>> {
  const query = validate(AnomalyQuerySchema, input.query ?? {});
  if (!query.ok) return err("QUERY_INVALID");
  const loaded = await loadRun(deps.runs, input);
  if (!loaded.ok) return loaded;
  const index = indexRun(loaded.value.run);
  const types = query.value.types === undefined ? undefined : new Set(query.value.types);
  const selected = index.run.result.anomalies
    .filter((anomaly) => types === undefined || types.has(anomaly.type))
    .sort((a, b) => (ANOMALY_ORDER.get(a.type) ?? 0) - (ANOMALY_ORDER.get(b.type) ?? 0) || compareText(a.anomalyId, b.anomalyId));
  const page = paginate(selected, query.value.page);
  const counts = new Map<AnomalyType, number>();
  for (const anomaly of index.run.result.anomalies) counts.set(anomaly.type, (counts.get(anomaly.type) ?? 0) + 1);
  const typeCounts = ANOMALY_TYPES.map((type): AnomalyCountView => ({ type, count: counts.get(type) ?? 0 }));
  const matchesByMovement = new Map<string, Match[]>();
  for (const match of index.run.result.matches) {
    push(matchesByMovement, match.bankMovementId, match);
    push(matchesByMovement, match.ledgerMovementId, match);
  }
  const relatedMatchIds = (anomaly: Anomaly): string[] => {
    const related = new Map<string, Match>();
    for (const id of anomaly.movementIds) {
      for (const match of matchesByMovement.get(id) ?? []) related.set(match.matchId, match);
    }
    return [...related.values()]
      .sort((a, b) => (RULE_ORDER.get(a.ruleId) ?? 0) - (RULE_ORDER.get(b.ruleId) ?? 0) || compareText(a.matchId, b.matchId))
      .map((match) => match.matchId);
  };
  const rows = page.rows.map((anomaly): AnomalyRow => ({
    anomalyId: anomaly.anomalyId,
    type: anomaly.type,
    ruleId: anomaly.evidence.ruleId,
    confidenceLevel: anomaly.evidence.confidenceLevel,
    movements: [...new Set(anomaly.movementIds)].sort(compareText).map((id): AnomalyMovementView => {
      const entry = index.movements.get(id);
      if (entry === undefined) throw new TypeError("Stored run has an Anomaly whose movements are not in its imports");
      return {
        movementId: id,
        source: entry.source,
        date: entry.movement.date,
        signedAmount: amountView(entry.movement.signedAmount),
        status: statusOf(index, id),
      };
    }),
    ...(anomaly.evidence.amountDifference === undefined ? {} : { amountDifference: amountView(anomaly.evidence.amountDifference) }),
    ...(anomaly.evidence.dateDifferenceDays === undefined ? {} : { dateDifferenceDays: anomaly.evidence.dateDifferenceDays }),
    ...(anomaly.evidence.candidateTotal === undefined ? {} : { candidateTotal: anomaly.evidence.candidateTotal }),
    relatedMatchIds: relatedMatchIds(anomaly),
  }));
  return ok({ run: header(index.run), typeCounts, page: { ...page, rows } });
}
