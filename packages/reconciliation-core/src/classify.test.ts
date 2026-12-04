import { describe, expect, it } from "vitest";
import { AnomalySchema, encodeContract, validate, type Direction, type Movement } from "@fiscalbridge/financial-contracts";
import { classifyUnmatched, feeKeywordIfPossibleFee, matchingFeeKeyword, normalizeDescription } from "./classify.js";
import { DEFAULT_FEE_KEYWORDS, createDefaultRuleConfig } from "./config.js";
import { anomalyId } from "./ids.js";
import { buildCandidateIndexes } from "./indexes.js";

function mv(id: string, minor: bigint, description: string, currency = "COP"): Movement {
  const direction: Direction = minor < 0n ? "Outflow" : "Inflow";
  return {
    movementId: id,
    accountScopeId: "DEMO-ACC-001",
    date: "2026-03-10",
    signedAmount: { minorUnits: minor, currency, scale: currency === "JPY" ? 0 : 2 },
    direction,
    originalAmountText: minor.toString(),
    originalReference: "",
    normalizedReference: "",
    description,
    originalValues: {},
    sourceRowNumber: 2,
  };
}

const config = createDefaultRuleConfig();

describe("fee keyword matching", () => {
  it("normalizes descriptions like references", () => {
    expect(normalizeDescription("Comisión bancaria")).toBe("COMISIONBANCARIA");
    expect(normalizeDescription("GMF 4 x 1.000")).toBe("GMF4X1000");
  });

  it("finds keywords after normalization, first in Rule_Config order", () => {
    expect(matchingFeeKeyword("Comisión manejo cuenta", DEFAULT_FEE_KEYWORDS)).toBe("COMISION");
    expect(matchingFeeKeyword("Impuesto 4 x 1000", DEFAULT_FEE_KEYWORDS)).toBe("4X1000");
    expect(matchingFeeKeyword("monthly service fee", DEFAULT_FEE_KEYWORDS)).toBe("FEE");
    expect(matchingFeeKeyword("Payment to DEMO Supplier", DEFAULT_FEE_KEYWORDS)).toBeUndefined();
    expect(matchingFeeKeyword("fee", [])).toBeUndefined();
  });
});

describe("feeKeywordIfPossibleFee", () => {
  // COP Fee_Max_Amount default: 50,000.00 = 5,000,000 minor units.
  it("requires a negative amount within Fee_Max_Amount", () => {
    expect(feeKeywordIfPossibleFee(mv("B1", -5_000_000n, "Comision"), config)).toBe("COMISION");
    expect(feeKeywordIfPossibleFee(mv("B1", -5_000_001n, "Comision"), config)).toBeUndefined();
    expect(feeKeywordIfPossibleFee(mv("B1", 1_000n, "Comision"), config)).toBeUndefined();
  });

  it("uses 0 for a currency without a configured Fee_Max_Amount", () => {
    const withoutCop = { ...config, feeMaxAmount: { USD: 5_000n } };
    expect(feeKeywordIfPossibleFee(mv("B1", -1n, "Bank fee"), withoutCop)).toBeUndefined();
    expect(feeKeywordIfPossibleFee(mv("B2", -1n, "Bank fee", "USD"), withoutCop)).toBe("FEE");
  });
});

describe("classifyUnmatched", () => {
  it("emits Possible_Bank_Fee, else Unmatched_* by source, only for unmatched movements", () => {
    const bank = [mv("B1", -1_000n, "Comisión"), mv("B2", -1_000n, "Rent"), mv("B3", 900n, "Fee refund"), mv("B4", 1n, "x")];
    const ledger = [mv("L1", 500n, "Invoice"), mv("L2", 1n, "x")];
    const indexes = buildCandidateIndexes(bank, ledger);
    if (!indexes.ok) throw new Error(indexes.error);
    const anomalies = classifyUnmatched(indexes.value, new Set(["B4", "L2"]), config);
    expect(anomalies.map((a) => [a.type, a.movementIds])).toEqual([
      ["Possible_Bank_Fee", ["B1"]],
      ["Unmatched_Bank_Movement", ["B2"]],
      ["Unmatched_Bank_Movement", ["B3"]],
      ["Unmatched_Ledger_Movement", ["L1"]],
    ]);
    const fee = anomalies[0];
    expect(fee?.evidence.comparedFields.feeKeyword).toBe("COMISION");
    expect(fee?.evidence.amountDifference).toBeUndefined();
    for (const anomaly of anomalies) {
      expect(anomaly.anomalyId).toBe(anomalyId(anomaly.type, anomaly.movementIds));
      const encoded = encodeContract(AnomalySchema, anomaly);
      expect(encoded.ok).toBe(true);
      if (encoded.ok) expect(validate(AnomalySchema, JSON.parse(JSON.stringify(encoded.value))).ok).toBe(true);
    }
  });
});
