import type { Scale } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import {
  FULL_BPS,
  amountSplit,
  countBps,
  countSplit,
  currencyIndicators,
  formatBps,
} from "./dashboard-indicators.js";
import { BAR_FULL_BPS, type AmountView, type CurrencyDashboard } from "./query-results.js";

function amount(minorUnits: bigint, currency = "COP", scale: Scale = 2): AmountView {
  return { money: { minorUnits, currency, scale }, decimal: String(minorUnits) };
}

function statuses(counts: Readonly<Record<string, number>>): CurrencyDashboard["bankByStatus"] {
  return (["Auto_Reconciled", "Manually_Reconciled", "Pending_Review", "Unmatched"] as const).map((status) => ({
    status,
    count: counts[status] ?? 0,
    total: amount(0n),
  }));
}

function figures(overrides: Partial<CurrencyDashboard>): CurrencyDashboard {
  const zero = amount(0n);
  return {
    currency: "COP",
    scale: 2,
    bankCount: 0,
    bankTotal: zero,
    ledgerCount: 0,
    ledgerTotal: zero,
    reconciledAmount: zero,
    pendingAmount: zero,
    reconciliationRate: "N/A",
    anomalyCounts: [],
    bankByStatus: statuses({}),
    ledgerByStatus: statuses({}),
    ...overrides,
  };
}

describe("countSplit", () => {
  it("groups Auto and Manually reconciled against Pending_Review and Unmatched", () => {
    const split = countSplit({ bankCount: 18, bankByStatus: statuses({ Auto_Reconciled: 9, Manually_Reconciled: 3, Pending_Review: 4, Unmatched: 2 }) });
    expect(split).toEqual({ reconciled: 12, pending: 6, total: 18, reconciledBps: 6666, pendingBps: 3334 });
  });

  it("rounds the reconciled share down so a chart never overstates reconciliation", () => {
    const split = countSplit({ bankCount: 3, bankByStatus: statuses({ Auto_Reconciled: 2, Unmatched: 1 }) });
    expect(split?.reconciledBps).toBe(6666);
    expect((split?.reconciledBps ?? 0) + (split?.pendingBps ?? 0)).toBe(FULL_BPS);
  });

  it("returns an empty split for a currency without bank movements", () => {
    expect(countSplit({ bankCount: 0, bankByStatus: statuses({}) })).toEqual({ reconciled: 0, pending: 0, total: 0, reconciledBps: 0, pendingBps: 0 });
  });

  it("refuses inputs whose status counts do not add up to the bank count", () => {
    expect(countSplit({ bankCount: 10, bankByStatus: statuses({ Auto_Reconciled: 4, Unmatched: 5 }) })).toBeUndefined();
  });
});

describe("amountSplit", () => {
  it("splits two amounts of the same currency", () => {
    expect(amountSplit(amount(200n), amount(100n))).toEqual({
      reconciledBps: 6666,
      pendingBps: 3334,
      reconciledLabel: "66.66",
      pendingLabel: "33.34",
    });
  });

  it("is exact above 2^53 minor units", () => {
    const big = 2n ** 60n + 1n;
    expect(amountSplit(amount(big), amount(big))).toMatchObject({ reconciledBps: 5000, pendingBps: 5000, reconciledLabel: "50.00" });
    const huge = 10n ** 30n;
    expect(amountSplit(amount(huge * 3n), amount(huge))).toMatchObject({ reconciledBps: 7500, pendingBps: 2500 });
  });

  it("gives no value for different currencies or scales (CURRENCY_MISMATCH)", () => {
    expect(amountSplit(amount(1n, "COP"), amount(1n, "USD"))).toBeUndefined();
    expect(amountSplit(amount(1n, "COP", 2), amount(1n, "COP", 0))).toBeUndefined();
  });

  it("gives no value for a zero total or a negative input", () => {
    expect(amountSplit(amount(0n), amount(0n))).toBeUndefined();
    expect(amountSplit(amount(-1n), amount(5n))).toBeUndefined();
  });

  it("labels a tiny non-zero reconciled share instead of printing 0.00", () => {
    const split = amountSplit(amount(1n), amount(10n ** 12n));
    expect(split?.reconciledBps).toBe(0);
    expect(split?.reconciledLabel).toBe("<0.01");
    expect(split?.pendingLabel).toBe("100.00");
  });

  it("shows a fully reconciled currency as 100.00 and 0.00", () => {
    expect(amountSplit(amount(500n), amount(0n))).toMatchObject({ reconciledLabel: "100.00", pendingLabel: "0.00", pendingBps: 0 });
  });
});

describe("chart scale", () => {
  it("is the basis-point scale of the timeline bars", () => {
    expect(FULL_BPS).toBe(BAR_FULL_BPS);
  });
});

describe("formatBps", () => {
  it.each([
    [0, "0.00"],
    [1, "0.01"],
    [50, "0.50"],
    [6667, "66.67"],
    [10_000, "100.00"],
  ])("formats %d basis points as %s", (bps, text) => {
    expect(formatBps(bps)).toBe(text);
  });
});

describe("countBps", () => {
  it("rounds down and tolerates an empty whole", () => {
    expect(countBps(1, 3)).toBe(3333);
    expect(countBps(0, 0)).toBe(0);
  });
});

describe("currencyIndicators", () => {
  const huge = 2n ** 60n + 1n;

  it("derives both chart splits from one dashboard entry, above 2^53 minor units", () => {
    const indicators = currencyIndicators(
      figures({
        bankCount: 18,
        reconciledAmount: amount(huge),
        pendingAmount: amount(huge),
        bankByStatus: statuses({ Auto_Reconciled: 9, Manually_Reconciled: 3, Pending_Review: 4, Unmatched: 2 }),
      }),
    );
    expect(indicators.count).toEqual({ reconciled: 12, pending: 6, total: 18, reconciledBps: 6666, pendingBps: 3334 });
    expect(indicators.amount).toMatchObject({ reconciledBps: 5000, pendingBps: 5000, reconciledLabel: "50.00", pendingLabel: "50.00" });
  });

  it("reports no amount split for a currency without bank amounts, and keeps the empty count split", () => {
    const indicators = currencyIndicators(figures({}));
    expect(indicators.amount).toBeUndefined();
    expect(indicators.count).toEqual({ reconciled: 0, pending: 0, total: 0, reconciledBps: 0, pendingBps: 0 });
  });

  it("does not change the dashboard entry it reads", () => {
    const input = figures({ bankCount: 3, bankByStatus: statuses({ Auto_Reconciled: 2, Unmatched: 1 }), reconciledAmount: amount(2n), pendingAmount: amount(1n) });
    const before = JSON.stringify(input, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
    currencyIndicators(input);
    expect(JSON.stringify(input, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value))).toBe(before);
  });
});
