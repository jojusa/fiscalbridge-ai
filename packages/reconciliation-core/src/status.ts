import {
  ANOMALY_TYPES,
  MOVEMENT_STATUSES,
  err,
  ok,
  type Anomaly,
  type AnomalyCounts,
  type CurrencyCode,
  type CurrencySummary,
  type Match,
  type Movement,
  type MovementStatus,
  type ReconciliationRate,
  type Result,
  type Scale,
  type StatusTotals,
} from "@fiscalbridge/financial-contracts";

/*
 * Movement_Status derivation and per-currency summary totals
 * (Requirements 6.11, 7.8, 11.2, 11.3, 4.5). Pure and reusable: the
 * Match_Status transition module recomputes both after every decision.
 */

/** Error code of `computeSummary`: one currency appears with two different Scales. */
export type SummaryErrorCode = "CURRENCY_MISMATCH";

/**
 * Precedence of Match_Status contributions (Req 6.11). Rejected, Superseded and
 * Reversed Matches do not contribute. A movement in both an Auto_Reconciled and
 * a Manually_Reconciled Match violates the no-reuse invariant and cannot arise
 * from the engine or the allowed transitions; Auto_Reconciled is reported then
 * so the result stays deterministic.
 */
const STATUS_RANK: Readonly<Partial<Record<Match["status"], { rank: number; status: MovementStatus }>>> = Object.freeze({
  Auto_Reconciled: { rank: 3, status: "Auto_Reconciled" },
  Manually_Reconciled: { rank: 2, status: "Manually_Reconciled" },
  Pending_Review: { rank: 1, status: "Pending_Review" },
});

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Movement_Status of every movement in `movementIds` (Req 6.11):
 * Auto_Reconciled or Manually_Reconciled when the movement belongs to a Match
 * with that status; otherwise Pending_Review when it belongs to a Pending_Review
 * Match; otherwise Unmatched. Matches referencing movements outside
 * `movementIds` add no keys. Keys are inserted in ascending Movement_ID order.
 */
export function deriveMovementStatus(
  movementIds: Iterable<string>,
  matches: readonly Pick<Match, "bankMovementId" | "ledgerMovementId" | "status">[],
): Record<string, MovementStatus> {
  const best = new Map<string, { rank: number; status: MovementStatus }>();
  for (const match of matches) {
    const contribution = STATUS_RANK[match.status];
    if (contribution === undefined) continue;
    for (const id of [match.bankMovementId, match.ledgerMovementId]) {
      const current = best.get(id);
      if (current === undefined || contribution.rank > current.rank) best.set(id, contribution);
    }
  }
  const ids = [...new Set(movementIds)].sort(compareCodeUnits);
  return Object.fromEntries(ids.map((id): [string, MovementStatus] => [id, best.get(id)?.status ?? "Unmatched"]));
}

/**
 * Reconciliation rate (Req 11.3): `reconciled / total` as a percentage rounded
 * half-up to one decimal place with integer arithmetic only, or `"N/A"` when
 * `total` is 0. `rate(2, 3) === "66.7"`, `rate(1, 8) === "12.5"`.
 */
export function reconciliationRate(reconciledCount: number, totalCount: number): ReconciliationRate {
  if (totalCount <= 0) return "N/A";
  const reconciled = BigInt(reconciledCount);
  const total = BigInt(totalCount);
  // tenths of a percent, half-up: floor((reconciled × 1000 × 2 + total) / (2 × total))
  const tenths = (reconciled * 2000n + total) / (2n * total);
  return `${(tenths / 10n).toString()}.${(tenths % 10n).toString()}`;
}

interface Accumulator {
  readonly scale: Scale;
  bankCount: number;
  bankTotal: bigint;
  ledgerCount: number;
  ledgerTotal: bigint;
  reconciledBankCount: number;
  reconciledAmount: bigint;
  pendingAmount: bigint;
  readonly bankByStatus: Record<MovementStatus, { count: number; total: bigint }>;
  readonly ledgerByStatus: Record<MovementStatus, { count: number; total: bigint }>;
  readonly anomalyCounts: Record<string, number>;
}

function emptyByStatus(): Record<MovementStatus, { count: number; total: bigint }> {
  const result = {} as Record<MovementStatus, { count: number; total: bigint }>;
  for (const status of MOVEMENT_STATUSES) result[status] = { count: 0, total: 0n };
  return result;
}

function newAccumulator(scale: Scale): Accumulator {
  const anomalyCounts: Record<string, number> = {};
  for (const type of ANOMALY_TYPES) anomalyCounts[type] = 0;
  return {
    scale,
    bankCount: 0,
    bankTotal: 0n,
    ledgerCount: 0,
    ledgerTotal: 0n,
    reconciledBankCount: 0,
    reconciledAmount: 0n,
    pendingAmount: 0n,
    bankByStatus: emptyByStatus(),
    ledgerByStatus: emptyByStatus(),
    anomalyCounts,
  };
}

function magnitude(minor: bigint): bigint {
  return minor < 0n ? -minor : minor;
}

function isReconciled(status: MovementStatus): boolean {
  return status === "Auto_Reconciled" || status === "Manually_Reconciled";
}

function toStatusTotals(
  byStatus: Record<MovementStatus, { count: number; total: bigint }>,
  currency: CurrencyCode,
  scale: Scale,
): StatusTotals {
  const result = {} as StatusTotals;
  for (const status of MOVEMENT_STATUSES) {
    const entry = byStatus[status];
    result[status] = { count: entry.count, total: { minorUnits: entry.total, currency, scale } };
  }
  return result;
}

/**
 * Per-currency summary (Requirements 7.8, 11.2, 11.3). Amounts never cross
 * currencies and are absolute values summed as bigint Minor_Units:
 *  - bankCount / bankTotal, ledgerCount / ledgerTotal: all movements of the side;
 *  - reconciledAmount: bank movements with Auto_Reconciled or Manually_Reconciled;
 *  - pendingAmount: bank movements with Pending_Review or Unmatched;
 *  - reconciliationRate: reconciled bank count / bank count (half-up, one
 *    decimal, integer arithmetic), `"N/A"` when the currency has no bank movement;
 *  - bankByStatus / ledgerByStatus: count and total per Movement_Status, so the
 *    four status totals of a side sum to that side's total;
 *  - anomalyCounts: per Anomaly_Type, the anomalies involving at least one
 *    movement of the currency. A Currency_Mismatch Anomaly therefore counts once
 *    in each currency it involves. Movement_IDs absent from the input are ignored.
 *
 * A movement missing from `movementStatus` counts as Unmatched. Currency keys
 * are in ascending order. `CURRENCY_MISMATCH` when one Currency_Code appears
 * with two Scales, which the engine's input guard rules out.
 */
export function computeSummary(
  bank: readonly Movement[],
  ledger: readonly Movement[],
  movementStatus: Readonly<Record<string, MovementStatus>>,
  anomalies: readonly Pick<Anomaly, "type" | "movementIds">[],
): Result<Record<CurrencyCode, CurrencySummary>, SummaryErrorCode> {
  const byCurrency = new Map<CurrencyCode, Accumulator>();
  const currencyOf = new Map<string, CurrencyCode>();

  const accumulatorFor = (m: Movement): Accumulator | undefined => {
    const { currency, scale } = m.signedAmount;
    let acc = byCurrency.get(currency);
    if (acc === undefined) {
      acc = newAccumulator(scale);
      byCurrency.set(currency, acc);
    }
    return acc.scale === scale ? acc : undefined;
  };
  const statusOf = (id: string): MovementStatus =>
    Object.hasOwn(movementStatus, id) ? (movementStatus[id] ?? "Unmatched") : "Unmatched";

  for (const m of bank) {
    const acc = accumulatorFor(m);
    if (acc === undefined) return err("CURRENCY_MISMATCH");
    currencyOf.set(m.movementId, m.signedAmount.currency);
    const amount = magnitude(m.signedAmount.minorUnits);
    const status = statusOf(m.movementId);
    acc.bankCount += 1;
    acc.bankTotal += amount;
    acc.bankByStatus[status].count += 1;
    acc.bankByStatus[status].total += amount;
    if (isReconciled(status)) {
      acc.reconciledBankCount += 1;
      acc.reconciledAmount += amount;
    } else {
      acc.pendingAmount += amount;
    }
  }
  for (const m of ledger) {
    const acc = accumulatorFor(m);
    if (acc === undefined) return err("CURRENCY_MISMATCH");
    currencyOf.set(m.movementId, m.signedAmount.currency);
    const amount = magnitude(m.signedAmount.minorUnits);
    const status = statusOf(m.movementId);
    acc.ledgerCount += 1;
    acc.ledgerTotal += amount;
    acc.ledgerByStatus[status].count += 1;
    acc.ledgerByStatus[status].total += amount;
  }
  for (const anomaly of anomalies) {
    const currencies = new Set<CurrencyCode>();
    for (const id of anomaly.movementIds) {
      const currency = currencyOf.get(id);
      if (currency !== undefined) currencies.add(currency);
    }
    for (const currency of currencies) {
      const acc = byCurrency.get(currency);
      if (acc !== undefined) acc.anomalyCounts[anomaly.type] = (acc.anomalyCounts[anomaly.type] ?? 0) + 1;
    }
  }

  const summary: Record<CurrencyCode, CurrencySummary> = {};
  for (const currency of [...byCurrency.keys()].sort(compareCodeUnits)) {
    const acc = byCurrency.get(currency);
    if (acc === undefined) continue;
    const money = (minorUnits: bigint) => ({ minorUnits, currency, scale: acc.scale });
    summary[currency] = {
      bankCount: acc.bankCount,
      bankTotal: money(acc.bankTotal),
      ledgerCount: acc.ledgerCount,
      ledgerTotal: money(acc.ledgerTotal),
      reconciledAmount: money(acc.reconciledAmount),
      pendingAmount: money(acc.pendingAmount),
      reconciliationRate: reconciliationRate(acc.reconciledBankCount, acc.bankCount),
      anomalyCounts: { ...acc.anomalyCounts } as AnomalyCounts,
      bankByStatus: toStatusTotals(acc.bankByStatus, currency, acc.scale),
      ledgerByStatus: toStatusTotals(acc.ledgerByStatus, currency, acc.scale),
    };
  }
  return ok(summary);
}
