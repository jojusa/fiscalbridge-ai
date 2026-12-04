/**
 * Feature: fiscalbridge-ai, Property 17: Totals consistency
 *
 * For all generated inputs, per source and currency, the summary total of each
 * Movement_Status equals the sum of absolute Signed_Amounts of movements with
 * that status, and the status totals sum to the input total. The dashboard
 * figures of Requirement 11.2 (counts, totals, reconciled and pending amounts,
 * reconciliation rate, count per Anomaly_Type) are recomputed with an
 * independent bigint oracle from the inputs and `result.movementStatus`, and no
 * summary mixes currencies.
 *
 * Totals are absolute values: Req 7.8 defines status totals as sums of absolute
 * Signed_Amounts that sum to the side total, and Req 11.3 defines reconciled
 * and pending amounts as absolute sums, so the bank and ledger totals of
 * Req 11.2 are absolute sums as well.
 *
 * **Validates: Requirements 7.8, 11.2, 11.3**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ANOMALY_TYPES,
  MOVEMENT_STATUSES,
  type CurrencyCode,
  type Money,
  type Movement,
  type MovementStatus,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, scaleOf, type EngineInput } from "../arbitraries.js";

interface CountTotal {
  count: number;
  total: bigint;
}

interface SideOracle {
  count: number;
  total: bigint;
  byStatus: Record<MovementStatus, CountTotal>;
}

interface CurrencyOracle {
  bank: SideOracle;
  ledger: SideOracle;
  reconciledBankCount: bigint;
  reconciledAmount: bigint;
  pendingAmount: bigint;
  anomalyCounts: Record<string, number>;
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function emptySide(): SideOracle {
  const byStatus = {} as Record<MovementStatus, CountTotal>;
  for (const status of MOVEMENT_STATUSES) byStatus[status] = { count: 0, total: 0n };
  return { count: 0, total: 0n, byStatus };
}

function emptyCurrency(): CurrencyOracle {
  const anomalyCounts: Record<string, number> = {};
  for (const type of ANOMALY_TYPES) anomalyCounts[type] = 0;
  return { bank: emptySide(), ledger: emptySide(), reconciledBankCount: 0n, reconciledAmount: 0n, pendingAmount: 0n, anomalyCounts };
}

/**
 * Oracle for Req 11.3: reconciled / total as a percentage, half-up to one
 * decimal place, integer arithmetic only. Computed as quotient and remainder of
 * tenths of a percent, rounding up when 2 × remainder ≥ total.
 */
function oracleRate(reconciled: bigint, total: bigint): string {
  if (total === 0n) return "N/A";
  const numerator = reconciled * 1000n;
  let tenths = numerator / total;
  if (2n * (numerator % total) >= total) tenths += 1n;
  return `${(tenths / 10n).toString()}.${(tenths % 10n).toString()}`;
}

function buildOracle(input: EngineInput, result: ReconciliationResult): Map<CurrencyCode, CurrencyOracle> {
  const oracle = new Map<CurrencyCode, CurrencyOracle>();
  const currencyOf = new Map<string, CurrencyCode>();
  const statusOf = (id: string): MovementStatus => {
    const status = result.movementStatus[id];
    if (status === undefined) throw new Error(`movement ${id} has no Movement_Status`);
    return status;
  };
  const add = (movement: Movement, side: "bank" | "ledger"): void => {
    const currency = movement.signedAmount.currency;
    currencyOf.set(movement.movementId, currency);
    let entry = oracle.get(currency);
    if (entry === undefined) {
      entry = emptyCurrency();
      oracle.set(currency, entry);
    }
    const amount = absolute(movement.signedAmount.minorUnits);
    const status = statusOf(movement.movementId);
    const sideOracle = entry[side];
    sideOracle.count += 1;
    sideOracle.total += amount;
    sideOracle.byStatus[status].count += 1;
    sideOracle.byStatus[status].total += amount;
    if (side === "bank") {
      if (status === "Auto_Reconciled" || status === "Manually_Reconciled") {
        entry.reconciledBankCount += 1n;
        entry.reconciledAmount += amount;
      } else {
        entry.pendingAmount += amount;
      }
    }
  };
  for (const m of input.bank) add(m, "bank");
  for (const m of input.ledger) add(m, "ledger");

  for (const anomaly of result.anomalies) {
    const currencies = new Set(anomaly.movementIds.flatMap((id) => {
      const currency = currencyOf.get(id);
      return currency === undefined ? [] : [currency];
    }));
    for (const currency of currencies) {
      const entry = oracle.get(currency);
      if (entry !== undefined) entry.anomalyCounts[anomaly.type] = (entry.anomalyCounts[anomaly.type] ?? 0) + 1;
    }
  }
  return oracle;
}

function expectMoney(money: Money, minorUnits: bigint, currency: CurrencyCode, label: string): void {
  expect(money.currency, `${currency} ${label}: currency`).toBe(currency);
  expect(money.scale, `${currency} ${label}: scale`).toBe(scaleOf(currency));
  expect(money.minorUnits, `${currency} ${label}: minor units`).toBe(minorUnits);
}

function checkTotals(input: EngineInput): void {
  const outcome = reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
  expect(outcome.ok, outcome.ok ? "" : `reconcile returned ${outcome.error}`).toBe(true);
  if (!outcome.ok) return;
  const result = outcome.value;
  const oracle = buildOracle(input, result);

  // Exactly the currencies of the input appear in the summary.
  expect(Object.keys(result.summaryByCurrency).sort()).toEqual([...oracle.keys()].sort());

  for (const [currency, expected] of oracle) {
    const summary = result.summaryByCurrency[currency];
    expect(summary, `summary for ${currency}`).toBeDefined();
    if (summary === undefined) continue;

    expect(summary.bankCount, `${currency} bankCount`).toBe(expected.bank.count);
    expect(summary.ledgerCount, `${currency} ledgerCount`).toBe(expected.ledger.count);
    expectMoney(summary.bankTotal, expected.bank.total, currency, "bankTotal");
    expectMoney(summary.ledgerTotal, expected.ledger.total, currency, "ledgerTotal");

    for (const [side, byStatus, sideOracle] of [
      ["bank", summary.bankByStatus, expected.bank],
      ["ledger", summary.ledgerByStatus, expected.ledger],
    ] as const) {
      expect(Object.keys(byStatus).sort(), `${currency} ${side} status keys`).toEqual([...MOVEMENT_STATUSES].sort());
      let countSum = 0;
      let totalSum = 0n;
      for (const status of MOVEMENT_STATUSES) {
        const entry = byStatus[status];
        // `byStatus` is typed as a total Record, so no narrowing is needed; the
        // runtime check still fails when the engine omits a status entry.
        expect(entry, `${currency} ${side} ${status}`).toBeDefined();
        expect(entry.count, `${currency} ${side} ${status} count`).toBe(sideOracle.byStatus[status].count);
        expectMoney(entry.total, sideOracle.byStatus[status].total, currency, `${side} ${status} total`);
        countSum += entry.count;
        totalSum += entry.total.minorUnits;
      }
      // Status totals sum to the side's input total.
      expect(countSum, `${currency} ${side} status counts sum`).toBe(sideOracle.count);
      expect(totalSum, `${currency} ${side} status totals sum`).toBe(sideOracle.total);
    }

    expectMoney(summary.reconciledAmount, expected.reconciledAmount, currency, "reconciledAmount");
    expectMoney(summary.pendingAmount, expected.pendingAmount, currency, "pendingAmount");
    expect(summary.reconciledAmount.minorUnits + summary.pendingAmount.minorUnits, `${currency} reconciled + pending`).toBe(
      expected.bank.total,
    );
    expect(summary.reconciliationRate, `${currency} reconciliationRate`).toBe(
      oracleRate(expected.reconciledBankCount, BigInt(expected.bank.count)),
    );
    expect(summary.anomalyCounts, `${currency} anomalyCounts`).toEqual(expected.anomalyCounts);
  }
}

describe("Feature: fiscalbridge-ai, Property 17: Totals consistency", () => {
  it("per source and currency, status totals equal absolute sums and add up to the input total", () => {
    fc.assert(
      fc.property(fc.oneof(engineInputArb(), engineInputArb({ zeroAmounts: true })), checkTotals),
      fcConfig,
    );
  });
});
