import { describe, expect, it } from "vitest";
import {
  ReconciliationResultSchema,
  createCurrencyTable,
  encodeContract,
  validate,
  type Direction,
  type Movement,
  type ReconciliationResult,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import { createDefaultRuleConfig } from "./config.js";
import { ENGINE_VERSION, reconcile } from "./reconcile.js";

interface Spec {
  date?: string;
  ref?: string;
  description?: string;
  currency?: string;
  scale?: 0 | 2 | 3;
}

function mv(id: string, minor: bigint, spec: Spec = {}): Movement {
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  const ref = spec.ref ?? "";
  return {
    movementId: id,
    accountScopeId: "DEMO-ACC-001",
    date: spec.date ?? "2026-03-10",
    signedAmount: { minorUnits: minor, currency: spec.currency ?? "COP", scale: spec.scale ?? 2 },
    direction,
    originalAmountText: minor.toString(),
    originalReference: ref,
    normalizedReference: ref,
    description: spec.description ?? `Synthetic ${id}`,
    originalValues: { amount: minor.toString() },
    sourceRowNumber: 2,
  };
}

const BANK: Movement[] = [
  mv("BANK-1", 100_000n, { ref: "INV001" }),
  mv("BANK-2", 200_000n, { ref: "INV002", date: "2026-03-12" }),
  mv("BANK-3", 333_300n, { date: "2026-03-11" }),
  mv("BANK-4", 1_000_000n, { ref: "INV004" }),
  mv("BANK-5", -150_000n, { description: "Comisión manejo" }),
];
const LEDGER: Movement[] = [
  mv("LEDGER-1", 100_000n, { ref: "INV001" }),
  mv("LEDGER-2", 200_000n, { ref: "INV002" }),
  mv("LEDGER-3", 333_300n),
  mv("LEDGER-4", 999_000n, { ref: "INV004" }),
  mv("LEDGER-6", 777_700n, { ref: "INV006" }),
];

function expectContractValid(result: ReconciliationResult): void {
  const encoded = encodeContract(ReconciliationResultSchema, result);
  expect(encoded.ok, JSON.stringify(encoded.ok ? "" : encoded.issues)).toBe(true);
  if (!encoded.ok) return;
  const decoded = validate(ReconciliationResultSchema, JSON.parse(JSON.stringify(encoded.value)));
  expect(decoded.ok, JSON.stringify(decoded.ok ? "" : decoded.issues)).toBe(true);
  if (decoded.ok) expect(decoded.value).toEqual(result);
}

function run(bank: readonly Movement[], ledger: readonly Movement[], config: RuleConfig = createDefaultRuleConfig()) {
  const result = reconcile(bank, ledger, config);
  if (!result.ok) throw new Error(result.error);
  expectContractValid(result.value);
  return result.value;
}

describe("reconcile", () => {
  it("applies R1–R4, classifies the rest and summarizes per currency", () => {
    const result = run(BANK, LEDGER);
    expect(result.engineVersion).toBe(ENGINE_VERSION);
    expect(result.ruleConfigVersion).toBe(1);

    const matches = result.matches.map((m) => [m.ruleId, m.bankMovementId, m.ledgerMovementId, m.status]);
    expect(matches).toEqual(
      expect.arrayContaining([
        ["R1_EXACT", "BANK-1", "LEDGER-1", "Auto_Reconciled"],
        ["R2_REFERENCE", "BANK-2", "LEDGER-2", "Auto_Reconciled"],
        ["R3_AMOUNT_DATE", "BANK-3", "LEDGER-3", "Pending_Review"],
        ["R4_AMOUNT_DIFFERENCE", "BANK-4", "LEDGER-4", "Pending_Review"],
      ]),
    );
    expect(matches).toHaveLength(4);
    expect(result.matches.find((m) => m.ruleId === "R4_AMOUNT_DIFFERENCE")?.evidence.amountDifference?.minorUnits).toBe(1_000n);

    const anomalies = result.anomalies.map((a) => [a.type, a.movementIds]);
    expect(anomalies).toEqual(
      expect.arrayContaining([
        ["Amount_Difference", ["BANK-4", "LEDGER-4"]],
        ["Possible_Bank_Fee", ["BANK-5"]],
        ["Unmatched_Ledger_Movement", ["LEDGER-6"]],
      ]),
    );
    expect(anomalies).toHaveLength(3);

    expect(result.movementStatus).toEqual({
      "BANK-1": "Auto_Reconciled",
      "BANK-2": "Auto_Reconciled",
      "BANK-3": "Pending_Review",
      "BANK-4": "Pending_Review",
      "BANK-5": "Unmatched",
      "LEDGER-1": "Auto_Reconciled",
      "LEDGER-2": "Auto_Reconciled",
      "LEDGER-3": "Pending_Review",
      "LEDGER-4": "Pending_Review",
      "LEDGER-6": "Unmatched",
    });

    const cop = result.summaryByCurrency.COP;
    expect(Object.keys(result.summaryByCurrency)).toEqual(["COP"]);
    expect(cop?.bankCount).toBe(5);
    expect(cop?.bankTotal.minorUnits).toBe(1_783_300n);
    expect(cop?.reconciledAmount.minorUnits).toBe(300_000n);
    expect(cop?.pendingAmount.minorUnits).toBe(1_483_300n);
    expect(cop?.reconciliationRate).toBe("40.0");
    expect(cop?.anomalyCounts.Possible_Bank_Fee).toBe(1);
    expect(cop?.anomalyCounts.Amount_Difference).toBe(1);
  });

  it("sorts outputs by ID and does not depend on input order", () => {
    const forward = run(BANK, LEDGER);
    const reversed = run([...BANK].reverse(), [...LEDGER].reverse());
    expect(reversed).toEqual(forward);
    const matchIds = forward.matches.map((m) => m.matchId);
    expect(matchIds).toEqual([...matchIds].sort());
    const anomalyIds = forward.anomalies.map((a) => a.anomalyId);
    expect(anomalyIds).toEqual([...anomalyIds].sort());
    expect(new Set(anomalyIds).size).toBe(anomalyIds.length);
  });

  it("preserves amounts above 2^53 Minor_Units exactly", () => {
    const big = 2n ** 53n + 1n;
    const result = run([mv("BANK-1", big, { ref: "BIG" })], [mv("LEDGER-1", big, { ref: "BIG" })]);
    expect(result.matches[0]?.status).toBe("Auto_Reconciled");
    expect(result.summaryByCurrency.COP?.reconciledAmount.minorUnits).toBe(big);
    expect(result.summaryByCurrency.COP?.ledgerByStatus.Auto_Reconciled.total.minorUnits).toBe(big);
  });

  it("returns an empty result for empty inputs", () => {
    const result = run([], []);
    expect(result.matches).toEqual([]);
    expect(result.anomalies).toEqual([]);
    expect(result.movementStatus).toEqual({});
    expect(result.summaryByCurrency).toEqual({});
  });

  it("records the Rule_Config version", () => {
    expect(run(BANK, LEDGER, { ...createDefaultRuleConfig(), version: 7 }).ruleConfigVersion).toBe(7);
  });

  it("returns RULE_CONFIG_INVALID for an invalid Rule_Config", () => {
    const config = createDefaultRuleConfig();
    expect(reconcile(BANK, LEDGER, { ...config, dateToleranceDays: 32 })).toEqual({ ok: false, error: "RULE_CONFIG_INVALID" });
    expect(reconcile(BANK, LEDGER, { ...config, feeMaxAmount: { XYZ: 1n } })).toEqual({
      ok: false,
      error: "RULE_CONFIG_INVALID",
    });
  });

  it("checks the Rule_Config against the given Currency_Table", () => {
    const table = createCurrencyTable({ COP: 2 });
    if (!table.ok) throw new Error(table.error);
    expect(reconcile(BANK, LEDGER, createDefaultRuleConfig(table.value), { currencyTable: table.value }).ok).toBe(true);
    // The default config has USD, EUR, JPY and KWD limits, which a COP-only table rejects.
    expect(reconcile(BANK, LEDGER, createDefaultRuleConfig(), { currencyTable: table.value })).toEqual({
      ok: false,
      error: "RULE_CONFIG_INVALID",
    });
  });

  it("returns DUPLICATE_MOVEMENT_ID for a repeated Movement_ID", () => {
    const config = createDefaultRuleConfig();
    expect(reconcile([mv("X-1", 1n)], [mv("X-1", 1n)], config)).toEqual({ ok: false, error: "DUPLICATE_MOVEMENT_ID" });
  });

  it("returns MOVEMENT_INVALID for a currency outside the table or a wrong Scale", () => {
    const config = createDefaultRuleConfig();
    expect(reconcile([mv("BANK-1", 1n, { currency: "XYZ" })], [], config)).toEqual({ ok: false, error: "MOVEMENT_INVALID" });
    expect(reconcile([mv("BANK-1", 1n, { currency: "JPY", scale: 2 })], [], config)).toEqual({
      ok: false,
      error: "MOVEMENT_INVALID",
    });
    const wrongDirection: Movement = { ...mv("BANK-1", 5n), direction: "Outflow" };
    expect(reconcile([wrongDirection], [], config)).toEqual({ ok: false, error: "MOVEMENT_INVALID" });
  });
});
