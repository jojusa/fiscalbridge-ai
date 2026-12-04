import {
  formatMoney,
  type ColumnMapping,
  type ManualDecision,
  type Match,
  type MatchStatus,
  type Movement,
  type MovementSource,
  type ReconciliationResult,
  type ReconciliationRun,
} from "@fiscalbridge/financial-contracts";
import { DEFAULT_FORMAT_PROFILE } from "./profile.js";

/**
 * Safe CSV export of a Reconciliation_Run (Requirements 13.1, 13.3, 4.12).
 *
 * Format: Default_Format_Profile (comma delimiter, `.` decimal separator, no
 * thousands separator, `YYYY-MM-DD` dates), RFC 4180 records ending in CRLF,
 * including after the last record. One header row (`EXPORT_COLUMNS`), then one
 * row per movement.
 *
 * Row order: every bank movement, then every ledger movement; within a source
 * by source row number, then Movement_ID. Identical input always yields an
 * identical string.
 *
 * Amount columns (`normalized_amount`, `amount_difference`) are built from
 * bigint Minor_Units with `formatMoney`, so each non-empty value matches
 * `^-?\d+(\.\d+)?$` and never receives a prefix. `amount_difference` is empty
 * when the movement has no Match or the Match Evidence carries no
 * Amount_Difference.
 *
 * Every other column is a text column: a cell that begins with `=`, `+`, `-`,
 * `@`, tab or carriage return gets a single leading `'` so spreadsheets do not
 * evaluate it (Requirement 13.3). This includes text such as a reference
 * `-ABC` or an Original_Amount_Text `-20.00`, which become `'-ABC` and
 * `'-20.00`. Cells containing the delimiter, `"`, CR or LF are then quoted
 * with inner quotes doubled.
 *
 * Per-movement Match columns describe one Match chosen by status, in this
 * order: Auto_Reconciled, Manually_Reconciled, Pending_Review, Reversed,
 * Superseded, Rejected; ties go to the smaller Match ID. `amount_difference`
 * is that Match's Evidence value (bank minus ledger), so both rows of a pair
 * show the same value. `anomaly_types` lists the distinct Anomaly_Types that
 * involve the movement, sorted and joined with `;`. `latest_manual_decision`
 * is the kind of the latest Manual_Decision on any Match of the movement (or a
 * pair decision naming the movement): greatest timestamp, and on equal
 * timestamps the later entry of `options.decisions`.
 *
 * Re-import (Requirement 13.5): the export can be imported with
 * `EXPORT_REIMPORT_MAPPING`, the Default_Format_Profile and the Signed_Column
 * layout with Invert_Sign false.
 */

/** Exported column headers, in Requirement 13.1 order. */
export const EXPORT_COLUMNS = [
  "source",
  "movement_id",
  "external_id",
  "account_scope_id",
  "date",
  "original_amount_text",
  "normalized_amount",
  "direction",
  "currency",
  "original_reference",
  "normalized_reference",
  "description",
  "movement_status",
  "match_id",
  "match_status",
  "counterpart_movement_id",
  "rule_id",
  "amount_difference",
  "anomaly_types",
  "latest_manual_decision",
] as const;
export type ExportColumn = (typeof EXPORT_COLUMNS)[number];

/** Columns holding amounts produced from bigint; never prefixed. */
export const EXPORT_AMOUNT_COLUMNS: readonly ExportColumn[] = ["normalized_amount", "amount_difference"];

/**
 * Column_Mapping that re-imports an export with the Signed_Column layout on
 * `normalized_amount`. `original_reference` is used as the reference so that a
 * reference made only of characters removed by normalization still counts as
 * a non-empty value; the `'` prefix is removed by normalization.
 */
export const EXPORT_REIMPORT_MAPPING: Readonly<ColumnMapping> = Object.freeze({
  date: "date",
  amount: "normalized_amount",
  currency: "currency",
  reference: "original_reference",
  description: "description",
});

/** The parts of a Reconciliation_Run the export reads. A full `ReconciliationRun` fits. */
export type ExportableRun = Pick<ReconciliationRun, "bankImport" | "ledgerImport">;

export interface ExportCsvOptions {
  /** Manual_Decisions of the run, in recorded order, for `latest_manual_decision`. */
  readonly decisions?: readonly ManualDecision[];
}

const FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r"]);
const LINE_END = "\r\n";

const MATCH_STATUS_RANK: Readonly<Record<MatchStatus, number>> = {
  Auto_Reconciled: 0,
  Manually_Reconciled: 1,
  Pending_Review: 2,
  Reversed: 3,
  Superseded: 4,
  Rejected: 5,
};

/** Code-unit string comparison, independent of locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Adds the formula-injection prefix to a text cell (Requirement 13.3). */
export function neutralizeTextCell(value: string): string {
  const first = value.charAt(0);
  return first !== "" && FORMULA_TRIGGERS.has(first) ? `'${value}` : value;
}

/** RFC 4180 field encoding for the Default_Format_Profile delimiter. */
function encodeField(value: string): string {
  const delimiter = DEFAULT_FORMAT_PROFILE.delimiter;
  if (value.includes(delimiter) || value.includes('"') || value.includes("\r") || value.includes("\n")) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function encodeRecord(cells: readonly string[]): string {
  return cells.map(encodeField).join(DEFAULT_FORMAT_PROFILE.delimiter) + LINE_END;
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function primaryMatch(matches: readonly Match[] | undefined): Match | undefined {
  let best: Match | undefined;
  for (const match of matches ?? []) {
    if (
      best === undefined ||
      MATCH_STATUS_RANK[match.status] < MATCH_STATUS_RANK[best.status] ||
      (match.status === best.status && compareText(match.matchId, best.matchId) < 0)
    ) {
      best = match;
    }
  }
  return best;
}

interface IndexedDecision {
  readonly decision: ManualDecision;
  readonly order: number;
}

function isLater(candidate: IndexedDecision, current: IndexedDecision | undefined): boolean {
  if (current === undefined) return true;
  const byTime = compareText(candidate.decision.timestamp, current.decision.timestamp);
  return byTime > 0 || (byTime === 0 && candidate.order > current.order);
}

function sortedMovements(movements: readonly Movement[]): Movement[] {
  return [...movements].sort((a, b) => a.sourceRowNumber - b.sourceRowNumber || compareText(a.movementId, b.movementId));
}

/**
 * Builds the export CSV of a run from its Import_Results and a
 * Reconciliation_Result with the Manual_Decisions applied. Pure; never
 * converts an amount to a JavaScript `number`.
 */
export function exportCsv(run: ExportableRun, result: ReconciliationResult, options: ExportCsvOptions = {}): string {
  const matchesByMovement = new Map<string, Match[]>();
  for (const match of result.matches) {
    pushTo(matchesByMovement, match.bankMovementId, match);
    pushTo(matchesByMovement, match.ledgerMovementId, match);
  }

  const anomalyTypesByMovement = new Map<string, Set<string>>();
  for (const anomaly of result.anomalies) {
    for (const movementId of anomaly.movementIds) {
      const types = anomalyTypesByMovement.get(movementId) ?? new Set<string>();
      types.add(anomaly.type);
      anomalyTypesByMovement.set(movementId, types);
    }
  }

  const latestByMatch = new Map<string, IndexedDecision>();
  const latestByPairMovement = new Map<string, IndexedDecision>();
  (options.decisions ?? []).forEach((decision, order) => {
    const entry = { decision, order };
    if (decision.matchId !== undefined) {
      if (isLater(entry, latestByMatch.get(decision.matchId))) latestByMatch.set(decision.matchId, entry);
    }
    for (const movementId of decision.movementIds ?? []) {
      if (isLater(entry, latestByPairMovement.get(movementId))) latestByPairMovement.set(movementId, entry);
    }
  });

  const latestDecision = (movementId: string, matches: readonly Match[] | undefined): string => {
    let latest = latestByPairMovement.get(movementId);
    for (const match of matches ?? []) {
      const candidate = latestByMatch.get(match.matchId);
      if (candidate !== undefined && isLater(candidate, latest)) latest = candidate;
    }
    return latest?.decision.kind ?? "";
  };

  const row = (source: MovementSource, movement: Movement): string => {
    const matches = matchesByMovement.get(movement.movementId);
    const match = primaryMatch(matches);
    const counterpart = match === undefined ? "" : source === "bank" ? match.ledgerMovementId : match.bankMovementId;
    const status = Object.hasOwn(result.movementStatus, movement.movementId) ? (result.movementStatus[movement.movementId] ?? "") : "";
    const anomalyTypes = [...(anomalyTypesByMovement.get(movement.movementId) ?? [])].sort(compareText).join(";");
    const difference = match?.evidence.amountDifference;

    const text: Record<Exclude<ExportColumn, "normalized_amount" | "amount_difference">, string> = {
      source,
      movement_id: movement.movementId,
      external_id: movement.externalId ?? "",
      account_scope_id: movement.accountScopeId,
      date: movement.date,
      original_amount_text: movement.originalAmountText,
      direction: movement.direction,
      currency: movement.signedAmount.currency,
      original_reference: movement.originalReference,
      normalized_reference: movement.normalizedReference,
      description: movement.description,
      movement_status: status,
      match_id: match?.matchId ?? "",
      match_status: match?.status ?? "",
      counterpart_movement_id: counterpart,
      rule_id: match?.ruleId ?? "",
      anomaly_types: anomalyTypes,
      latest_manual_decision: latestDecision(movement.movementId, matches),
    };
    const amounts = {
      normalized_amount: formatMoney(movement.signedAmount),
      amount_difference: difference === undefined ? "" : formatMoney(difference),
    };
    return encodeRecord(
      EXPORT_COLUMNS.map((column) =>
        column === "normalized_amount" || column === "amount_difference" ? amounts[column] : neutralizeTextCell(text[column]),
      ),
    );
  };

  let csv = encodeRecord(EXPORT_COLUMNS);
  for (const movement of sortedMovements(run.bankImport.movements)) csv += row("bank", movement);
  for (const movement of sortedMovements(run.ledgerImport.movements)) csv += row("ledger", movement);
  return csv;
}
