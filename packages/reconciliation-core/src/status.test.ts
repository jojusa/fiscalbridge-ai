import { describe, expect, it } from "vitest";
import {
  CurrencySummarySchema,
  encodeContract,
  validate,
  type Direction,
  type Match,
  type MatchStatus,
  type Movement,
} from "@fiscalbridge/financial-contracts";
import { computeSummary, deriveMovementStatus, reconciliationRate } from "./status.js";

function mv(id: string, minor: bigint, currency = "COP", scale: 0 | 2 | 3 = 2): Movement {
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  return {
    movementId: id,
    accountScopeId: "DEMO-ACC-001",
    date: "2026-03-10",
    signedAmount: { minorUnits: minor, currency, scale },
    direction,
    originalAmountText: minor.toString(),
    originalReference: "",
    normalizedReference: "",
    description: `Synthetic ${id}`,
    originalValues: {},
    sourceRowNumber: 2,
  };
}

function link(bank: string, ledger: string, status: MatchStatus): Pick<Match, "bankMovementId" | "ledgerMovementId" | "status"> {
  return { bankMovementId: bank, ledgerMovementId: ledger, status };
}

describe("deriveMovementStatus", () => {
  it("applies the Req 6.11 precedence and ignores Rejected, Superseded and Reversed", () => {
    const status = deriveMovementStatus(
      ["B5", "B1", "B2", "B3", "B4", "L1", "L2", "L3", "L4"],
      [
        link("B1", "L1", "Auto_Reconciled"),
        link("B1", "L2", "Pending_Review"),
        link("B2", "L2", "Manually_Reconciled"),
        link("B3", "L3", "Pending_Review"),
        link("B3", "L3", "Rejected"),
        link("B4", "L4", "Reversed"),
        link("B4", "L3", "Superseded"),
      ],
    );
    expect(status).toEqual({
      B1: "Auto_Reconciled",
      B2: "Manually_Reconciled",
      B3: "Pending_Review",
      B4: "Unmatched",
      B5: "Unmatched",
      L1: "Auto_Reconciled",
      L2: "Manually_Reconciled",
      L3: "Pending_Review",
      L4: "Unmatched",
    });
    expect(Object.keys(status)).toEqual([...Object.keys(status)].sort());
  });

  it("adds no key for a movement absent from the input", () => {
    expect(deriveMovementStatus(["B1"], [link("B1", "LX", "Auto_Reconciled")])).toEqual({ B1: "Auto_Reconciled" });
  });
});

describe("reconciliationRate", () => {
  it.each([
    [2, 3, "66.7"],
    [1, 8, "12.5"],
    [1, 16, "6.3"], // 6.25 rounds half-up
    [1, 2000, "0.1"], // 0.05 rounds half-up
    [1, 2001, "0.0"],
    [0, 5, "0.0"],
    [5, 5, "100.0"],
    [1, 3, "33.3"],
  ])("%i of %i is %s", (reconciled, total, expected) => {
    expect(reconciliationRate(reconciled, total)).toBe(expected);
  });

  it("is N/A when there are no bank movements", () => {
    expect(reconciliationRate(0, 0)).toBe("N/A");
  });
});

describe("computeSummary", () => {
  const big = 2n ** 53n + 7n;
  const bank = [mv("B1", -big), mv("B2", 300n), mv("B3", -50n), mv("BJ", 700n, "JPY", 0)];
  const ledger = [mv("L1", -big), mv("L2", 300n), mv("LK", 1500n, "KWD", 3)];
  const status = deriveMovementStatus(
    [...bank, ...ledger].map((m) => m.movementId),
    [link("B1", "L1", "Auto_Reconciled"), link("B2", "L2", "Pending_Review")],
  );
  const anomalies = [
    { type: "Unmatched_Bank_Movement" as const, movementIds: ["B3"] },
    { type: "Currency_Mismatch" as const, movementIds: ["BJ", "LK"] },
    { type: "Unmatched_Ledger_Movement" as const, movementIds: ["LK"] },
  ];

  it("separates currencies and sums absolute amounts with bigint, above 2^53", () => {
    const result = computeSummary(bank, ledger, status, anomalies);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.value)).toEqual(["COP", "JPY", "KWD"]);
    const cop = result.value.COP;
    expect(cop).toBeDefined();
    if (cop === undefined) return;
    expect(cop.bankCount).toBe(3);
    expect(cop.bankTotal.minorUnits).toBe(big + 350n);
    expect(cop.ledgerCount).toBe(2);
    expect(cop.ledgerTotal.minorUnits).toBe(big + 300n);
    expect(cop.reconciledAmount.minorUnits).toBe(big);
    expect(cop.pendingAmount.minorUnits).toBe(350n);
    expect(cop.reconciliationRate).toBe("33.3");
    expect(cop.bankByStatus.Auto_Reconciled).toEqual({ count: 1, total: { minorUnits: big, currency: "COP", scale: 2 } });
    expect(cop.bankByStatus.Pending_Review.total.minorUnits).toBe(300n);
    expect(cop.bankByStatus.Unmatched.total.minorUnits).toBe(50n);
    expect(cop.bankByStatus.Manually_Reconciled.count).toBe(0);
    expect(cop.ledgerByStatus.Pending_Review.count).toBe(1);
    expect(cop.anomalyCounts.Unmatched_Bank_Movement).toBe(1);
    expect(cop.anomalyCounts.Currency_Mismatch).toBe(0);

    const jpy = result.value.JPY;
    const kwd = result.value.KWD;
    expect(jpy?.bankTotal).toEqual({ minorUnits: 700n, currency: "JPY", scale: 0 });
    expect(jpy?.anomalyCounts.Currency_Mismatch).toBe(1);
    expect(kwd?.bankCount).toBe(0);
    expect(kwd?.reconciliationRate).toBe("N/A");
    expect(kwd?.reconciledAmount).toEqual({ minorUnits: 0n, currency: "KWD", scale: 3 });
    expect(kwd?.anomalyCounts.Currency_Mismatch).toBe(1);
    expect(kwd?.anomalyCounts.Unmatched_Ledger_Movement).toBe(1);

    for (const summary of Object.values(result.value)) {
      const encoded = encodeContract(CurrencySummarySchema, summary);
      expect(encoded.ok).toBe(true);
      if (encoded.ok) expect(validate(CurrencySummarySchema, JSON.parse(JSON.stringify(encoded.value))).ok).toBe(true);
    }
  });

  it("status totals sum to the side total", () => {
    const result = computeSummary(bank, ledger, status, []);
    if (!result.ok) throw new Error(result.error);
    for (const summary of Object.values(result.value)) {
      const bankSum = Object.values(summary.bankByStatus).reduce((acc, s) => acc + s.total.minorUnits, 0n);
      const ledgerSum = Object.values(summary.ledgerByStatus).reduce((acc, s) => acc + s.total.minorUnits, 0n);
      expect(bankSum).toBe(summary.bankTotal.minorUnits);
      expect(ledgerSum).toBe(summary.ledgerTotal.minorUnits);
    }
  });

  it("returns CURRENCY_MISMATCH when one currency has two Scales", () => {
    expect(computeSummary([mv("B1", 1n, "COP", 2)], [mv("L1", 1n, "COP", 0)], {}, [])).toEqual({
      ok: false,
      error: "CURRENCY_MISMATCH",
    });
  });
});
