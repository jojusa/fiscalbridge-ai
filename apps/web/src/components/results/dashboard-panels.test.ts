import type { Scale } from "@fiscalbridge/financial-contracts";
import { currencyIndicators, type AmountView, type CurrencyDashboard, type CurrencyIndicators } from "@fiscalbridge/reconciliation-application";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// `next/link` needs the Next.js router at render time; a plain anchor is enough to read the markup.
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { readonly href: string; readonly children?: unknown } & Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children as never),
}));

const { CurrencyCard } = await import("./dashboard-panels");

function amount(minorUnits: bigint, decimal: string, currency: string, scale: Scale = 2): AmountView {
  return { money: { minorUnits, currency, scale }, decimal };
}

const STATUS_ORDER = ["Auto_Reconciled", "Manually_Reconciled", "Pending_Review", "Unmatched"] as const;

function figures(overrides: Partial<CurrencyDashboard> & { readonly currency: string }): CurrencyDashboard {
  const zero = amount(0n, "0.00", overrides.currency);
  return {
    scale: 2,
    bankCount: 0,
    bankTotal: zero,
    ledgerCount: 0,
    ledgerTotal: zero,
    reconciledAmount: zero,
    pendingAmount: zero,
    reconciliationRate: "N/A",
    anomalyCounts: [],
    bankByStatus: STATUS_ORDER.map((status) => ({ status, count: 0, total: zero })),
    ledgerByStatus: STATUS_ORDER.map((status) => ({ status, count: 0, total: zero })),
    ...overrides,
  };
}

function render(value: CurrencyDashboard, indicators: CurrencyIndicators = currencyIndicators(value)): string {
  return renderToStaticMarkup(createElement(CurrencyCard, { figures: value, indicators }));
}

describe("CurrencyCard", () => {
  // 2^60 + 1 minor units is above Number.MAX_SAFE_INTEGER: the text must survive unchanged.
  const huge = 2n ** 60n + 1n;
  const withMoney = figures({
    currency: "COP",
    bankCount: 18,
    bankTotal: amount(huge * 2n, "2305843009213693954.00", "COP"),
    ledgerCount: 16,
    ledgerTotal: amount(huge, "1152921504606846977.00", "COP"),
    reconciledAmount: amount(huge, "1152921504606846977.00", "COP"),
    pendingAmount: amount(huge, "1152921504606846977.00", "COP"),
    reconciliationRate: "66.7",
    bankByStatus: [
      { status: "Auto_Reconciled", count: 9, total: amount(0n, "0.00", "COP") },
      { status: "Manually_Reconciled", count: 3, total: amount(0n, "0.00", "COP") },
      { status: "Pending_Review", count: 4, total: amount(0n, "0.00", "COP") },
      { status: "Unmatched", count: 2, total: amount(0n, "0.00", "COP") },
    ],
  });

  it("prints the exact decimal strings of the use case, including amounts above 2^53 minor units", () => {
    const html = render(withMoney);
    expect(html).toContain('data-amount="2305843009213693954.00"');
    expect(html).toContain('data-amount="1152921504606846977.00"');
    expect(html).toContain("2,305,843,009,213,693,954.00");
  });

  it("shows the engine's reconciliation rate and the movement counts by state", () => {
    const html = render(withMoney);
    expect(html).toContain('data-testid="reconciliation-rate">66.7%');
    expect(html).toMatch(/data-testid="reconciled-count">12</);
    expect(html).toMatch(/data-testid="pending-count">6</);
    expect(html).toContain('data-reconciled-bps="6666"');
  });

  it("splits the amount bar at exactly half when reconciled equals pending, and labels the chart as an approximation", () => {
    const html = render(withMoney);
    expect(html).toContain('data-chart="stacked-bar" data-reconciled-bps="5000"');
    expect(html).toContain("50.00%");
    expect(html).toContain('data-testid="chart-approximation"');
  });

  it("renders the indicators it receives and derives none itself", () => {
    // Splits that the figures alone would never produce prove that the card only presents them.
    const given: CurrencyIndicators = {
      count: { reconciled: 7, pending: 1, total: 8, reconciledBps: 1234, pendingBps: 8766 },
      amount: { reconciledBps: 4321, pendingBps: 5679, reconciledLabel: "43.21", pendingLabel: "56.79" },
    };
    const html = render(withMoney, given);
    expect(html).toContain('data-reconciled-bps="1234"');
    expect(html).toContain('data-reconciled-bps="4321"');
    expect(html).toMatch(/data-testid="reconciled-count">7</);
    expect(html).toContain("43.21%");
    expect(html).toContain("56.79%");
  });
  it("draws neither chart body when no indicators can be computed", () => {
    const html = render(withMoney, { count: undefined, amount: undefined });
    expect(html).toContain('data-testid="amount-chart-none"');
    expect(html).not.toContain('data-chart="stacked-bar"');
    expect(html).not.toContain('data-testid="reconciled-count"');
  });
  it("renders one currency per card, with the currency code on the card", () => {
    const html = render(withMoney);
    expect(html).toContain('data-currency="COP"');
    expect(html).not.toContain("USD");
  });

  it("draws no amount chart and shows N/A for a currency without bank movements", () => {
    const html = render(figures({ currency: "EUR" }));
    expect(html).toContain('data-testid="amount-chart-none"');
    expect(html).toContain("N/A");
    expect(html).not.toContain('data-chart="stacked-bar"');
  });

  it("keeps the test ids that the E2E suite reads", () => {
    const html = render(withMoney);
    for (const id of ["currency-card", "bank-count", "ledger-count", "reconciled-amount", "pending-amount", "reconciliation-rate"]) {
      expect(html).toContain(`data-testid="${id}"`);
    }
  });
});
