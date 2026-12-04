import type { Anomaly, Evidence, Money, ReconciliationResult } from "@fiscalbridge/financial-contracts";
import { INJECTION, SCOPE, TWO_POW_53, amountFields, anomalyOf, ambiguousCase, cop, feeCase, r4Case, resultOf } from "./prompt-fixtures.js";

// One case per Anomaly_Type, mirroring the Evidence shapes of reconciliation-core
// (same shapes as the deterministic.test.ts fixtures). Each case carries its own
// Reconciliation_Result. Lists stay within the prompt caps so the Mock_LLM_Provider
// sees the complete Evidence.

export interface AnomalyCase {
  readonly anomaly: Anomaly;
  readonly run: ReconciliationResult;
}

function duplicateCase(): AnomalyCase {
  const evidence: Evidence = {
    ruleId: "PREPASS",
    ruleVersion: 1,
    movementIds: ["BANK-D1", "BANK-D2"],
    comparedFields: {
      source: "bank",
      date: "2026-03-02",
      ...amountFields("signedAmount", cop(-1250050n)),
      signatureBasis: "reference",
      normalizedReference: "PAY77",
      groupSize: "2",
      chunkIndex: "1",
      chunkCount: "1",
      referenceMatchKind: "Exact",
      "members.0.originalReference": "PAY77",
      "members.1.originalReference": INJECTION,
    },
    confidenceLevel: "Low",
  };
  return { anomaly: anomalyOf("Potential_Duplicate", evidence), run: resultOf([], { "BANK-D1": "Unmatched", "BANK-D2": "Unmatched" }) };
}

function collisionCase(): AnomalyCase {
  const evidence: Evidence = {
    ruleId: "PREPASS",
    ruleVersion: 1,
    movementIds: ["LEDGER-X1", "LEDGER-X2", "LEDGER-X3"],
    comparedFields: {
      source: "ledger",
      normalizedReference: "ORDER9",
      referenceMatchKind: "Normalized",
      groupSize: "5",
      chunkIndex: "1",
      chunkCount: "2",
      "members.0.originalReference": "order 9",
      "members.0.currency": "COP",
      "members.1.originalReference": INJECTION,
      "members.1.currency": "USD",
      "members.2.originalReference": "ORDER-9",
      "members.2.currency": "COP",
    },
    confidenceLevel: "Low",
  };
  return {
    anomaly: anomalyOf("Reference_Collision", evidence),
    run: resultOf([], { "LEDGER-X1": "Pending_Review", "LEDGER-X2": "Unmatched", "LEDGER-X3": "Unmatched" }),
  };
}

function currencyMismatchCase(): AnomalyCase {
  const evidence: Evidence = {
    ruleId: "PREPASS",
    ruleVersion: 1,
    movementIds: ["BANK-M1", "LEDGER-M1"],
    comparedFields: {
      normalizedReference: "FX42",
      referenceMatchKind: "Exact",
      "bank.currency": "USD",
      "ledger.currency": "COP",
      bankGroupSize: "1",
      ledgerGroupSize: "1",
      chunkIndex: "1",
      chunkCount: "1",
      "bank.0.originalReference": "FX42",
      "ledger.0.originalReference": "FX42",
    },
    dateDifferenceDays: -1,
    confidenceLevel: "Low",
  };
  return { anomaly: anomalyOf("Currency_Mismatch", evidence), run: resultOf([], { "BANK-M1": "Unmatched", "LEDGER-M1": "Unmatched" }) };
}

function unmatchedCase(type: "Unmatched_Bank_Movement" | "Unmatched_Ledger_Movement", id: string, amount: Money): AnomalyCase {
  const evidence: Evidence = {
    ruleId: "CLASSIFY",
    ruleVersion: 1,
    movementIds: [id],
    comparedFields: {
      source: type === "Unmatched_Bank_Movement" ? "bank" : "ledger",
      date: "2026-03-15",
      ...amountFields("signedAmount", amount),
      direction: amount.minorUnits < 0n ? "Outflow" : "Inflow",
      accountScopeId: SCOPE,
      originalReference: INJECTION,
      normalizedReference: "",
    },
    confidenceLevel: "Low",
  };
  return { anomaly: anomalyOf(type, evidence), run: resultOf([], { [id]: "Unmatched" }) };
}

/** Scale 3 bank inflow and a Scale 0 ledger outflow above 2^53 Minor_Units. */
export const KWD_AMOUNT: Money = { minorUnits: 1500n, currency: "KWD", scale: 3 };
export const JPY_AMOUNT: Money = { minorUnits: -(TWO_POW_53 * 10n + 3n), currency: "JPY", scale: 0 };

export function allAnomalyCases(): readonly AnomalyCase[] {
  return [
    r4Case(),
    ambiguousCase(20, (i) => `ref ${String(i)}`),
    duplicateCase(),
    collisionCase(),
    currencyMismatchCase(),
    feeCase(INJECTION),
    unmatchedCase("Unmatched_Bank_Movement", "BANK-U1", KWD_AMOUNT),
    unmatchedCase("Unmatched_Ledger_Movement", "LEDGER-U1", JPY_AMOUNT),
  ];
}
