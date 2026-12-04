import { describe, expect, it } from "vitest";
import {
  DEFAULT_CURRENCY_TABLE,
  RuleConfigSchema,
  createCurrencyTable,
  parseContractJson,
  serializeContract,
  type CurrencyTable,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import {
  DEFAULT_RULE_CONFIG,
  amountDifferenceLimitBpsOf,
  amountDifferenceLimitOf,
  checkRuleConfig,
  createDefaultRuleConfig,
  feeMaxAmountOf,
  validateRuleConfig,
} from "./config.js";

const INVALID = { ok: false, error: "RULE_CONFIG_INVALID" };

function tableOf(scales: Record<string, number>): CurrencyTable {
  const created = createCurrencyTable(scales);
  if (!created.ok) throw new Error("test table must be valid");
  return created.value;
}

function withOverrides(overrides: Partial<RuleConfig>): RuleConfig {
  return { ...createDefaultRuleConfig(), ...overrides };
}

describe("DEFAULT_RULE_CONFIG (Requirement 6.12)", () => {
  it("has the documented scalar defaults", () => {
    expect(DEFAULT_RULE_CONFIG).toMatchObject({
      contractVersion: 1,
      version: 1,
      enabledRules: ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"],
      dateToleranceDays: 3,
      r3AutoAccept: false,
      maxCandidatesPerMovement: 20,
      feeKeywords: ["COMISION", "COMMISSION", "FEE", "GMF", "4X1000", "CHARGE"],
      groupMatching: false,
    });
    expect(DEFAULT_RULE_CONFIG.amountDifferenceLimitBps).toBeUndefined();
  });

  it("converts the per-currency demo limits to Minor_Units at the table Scale", () => {
    expect(DEFAULT_RULE_CONFIG.amountDifferenceLimit).toEqual({
      COP: 500_000n,
      EUR: 500n,
      JPY: 500n,
      KWD: 1_500n,
      USD: 500n,
    });
    expect(DEFAULT_RULE_CONFIG.feeMaxAmount).toEqual({
      COP: 5_000_000n,
      EUR: 5_000n,
      JPY: 5_000n,
      KWD: 15_000n,
      USD: 5_000n,
    });
  });

  it("passes the contract schema and the default Currency_Table check", () => {
    expect(validateRuleConfig(DEFAULT_RULE_CONFIG, DEFAULT_CURRENCY_TABLE)).toEqual({ ok: true, value: DEFAULT_RULE_CONFIG });
  });

  it("is deeply frozen, while createDefaultRuleConfig returns independent copies", () => {
    expect(Object.isFrozen(DEFAULT_RULE_CONFIG)).toBe(true);
    expect(Object.isFrozen(DEFAULT_RULE_CONFIG.feeKeywords)).toBe(true);
    expect(Object.isFrozen(DEFAULT_RULE_CONFIG.amountDifferenceLimit)).toBe(true);
    const copy = createDefaultRuleConfig();
    copy.feeKeywords.push("EXTRA");
    copy.amountDifferenceLimit.USD = 1n;
    expect(DEFAULT_RULE_CONFIG.feeKeywords).not.toContain("EXTRA");
    expect(DEFAULT_RULE_CONFIG.amountDifferenceLimit.USD).toBe(500n);
  });

  it("follows another table's Scales and omits currencies the table lacks or cannot represent", () => {
    const config = createDefaultRuleConfig(tableOf({ USD: 4, KWD: 0, GBP: 2 }));
    expect(config.amountDifferenceLimit).toEqual({ USD: 50_000n });
    expect(config.feeMaxAmount).toEqual({ KWD: 15n, USD: 500_000n });
    expect(validateRuleConfig(config, tableOf({ USD: 4, KWD: 0, GBP: 2 })).ok).toBe(true);
  });
});

describe("validateRuleConfig (Requirement 6.13)", () => {
  it.each([
    ["Date_Tolerance_Days -1", { dateToleranceDays: -1 }],
    ["Date_Tolerance_Days 32", { dateToleranceDays: 32 }],
    ["fractional Date_Tolerance_Days", { dateToleranceDays: 1.5 }],
    ["Max_Candidates_Per_Movement 1", { maxCandidatesPerMovement: 1 }],
    ["Max_Candidates_Per_Movement 101", { maxCandidatesPerMovement: 101 }],
    ["a negative Amount_Difference_Limit", { amountDifferenceLimit: { USD: -1n } }],
    ["a negative Fee_Max_Amount", { feeMaxAmount: { COP: -100n } }],
    ["Amount_Difference_Limit_Bps -1", { amountDifferenceLimitBps: { USD: -1 } }],
    ["Amount_Difference_Limit_Bps 10001", { amountDifferenceLimitBps: { USD: 10_001 } }],
    ["a limit for a currency outside the table", { amountDifferenceLimit: { GBP: 100n } }],
    ["a fee limit for a currency outside the table", { feeMaxAmount: { GBP: 100n } }],
    ["a bps limit for a currency outside the table", { amountDifferenceLimitBps: { GBP: 10 } }],
    ["a duplicated rule", { enabledRules: ["R1_EXACT", "R1_EXACT"] as RuleConfig["enabledRules"] }],
  ])("rejects %s with RULE_CONFIG_INVALID", (_label, overrides) => {
    expect(validateRuleConfig(withOverrides(overrides), DEFAULT_CURRENCY_TABLE)).toStrictEqual(INVALID);
  });

  it.each([
    ["the lower bounds", { dateToleranceDays: 0, maxCandidatesPerMovement: 2, amountDifferenceLimitBps: { USD: 0 } }],
    ["the upper bounds", { dateToleranceDays: 31, maxCandidatesPerMovement: 100, amountDifferenceLimitBps: { USD: 10_000 } }],
    ["zero limits and no currencies", { amountDifferenceLimit: {}, feeMaxAmount: { JPY: 0n } }],
    ["a limit above 2^53 Minor_Units", { amountDifferenceLimit: { COP: 2n ** 53n + 1n } }],
  ])("accepts %s", (_label, overrides) => {
    const config = withOverrides(overrides);
    expect(validateRuleConfig(config, DEFAULT_CURRENCY_TABLE)).toEqual({ ok: true, value: config });
  });

  it("rejects a value that bypasses the type system without throwing", () => {
    const malformed = { ...createDefaultRuleConfig(), feeMaxAmount: { USD: 5 } } as unknown as RuleConfig;
    expect(validateRuleConfig(malformed, DEFAULT_CURRENCY_TABLE)).toStrictEqual(INVALID);
    expect(validateRuleConfig(null as unknown as RuleConfig, DEFAULT_CURRENCY_TABLE)).toStrictEqual(INVALID);
  });

  it("rejects a prototype-name currency key", () => {
    const amountDifferenceLimit = JSON.parse('{"__proto__": "1"}') as Record<string, bigint>;
    expect(validateRuleConfig(withOverrides({ amountDifferenceLimit }), DEFAULT_CURRENCY_TABLE)).toStrictEqual(INVALID);
  });
});

describe("checkRuleConfig", () => {
  it("reports field paths and codes, sorted by path", () => {
    const config = withOverrides({ feeMaxAmount: { GBP: 1n, CHF: 2n }, amountDifferenceLimit: { ZAR: 1n } });
    expect(checkRuleConfig(config, DEFAULT_CURRENCY_TABLE)).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({ path: "amountDifferenceLimit.ZAR", code: "CURRENCY_UNSUPPORTED" }),
        expect.objectContaining({ path: "feeMaxAmount.CHF", code: "CURRENCY_UNSUPPORTED" }),
        expect.objectContaining({ path: "feeMaxAmount.GBP", code: "CURRENCY_UNSUPPORTED" }),
      ],
    });
  });

  it("reports range violations with the schema codes", () => {
    const checked = checkRuleConfig(withOverrides({ dateToleranceDays: 40 }), DEFAULT_CURRENCY_TABLE);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.issues).toContainEqual(expect.objectContaining({ path: "dateToleranceDays", code: "VALUE_OUT_OF_RANGE" }));
  });

  it("returns a validated copy equal to the input, and the JSON form round-trips", () => {
    const checked = checkRuleConfig(DEFAULT_RULE_CONFIG, DEFAULT_CURRENCY_TABLE);
    expect(checked.ok && checked.value).not.toBe(DEFAULT_RULE_CONFIG);
    expect(checked.ok && checked.value).toEqual(DEFAULT_RULE_CONFIG);
    const json = serializeContract(RuleConfigSchema, DEFAULT_RULE_CONFIG);
    expect(json.ok && parseContractJson(RuleConfigSchema, json.value)).toEqual({ ok: true, value: DEFAULT_RULE_CONFIG });
  });
});

describe("per-currency limit lookups", () => {
  it("returns the configured Minor_Units", () => {
    expect(amountDifferenceLimitOf(DEFAULT_RULE_CONFIG, "KWD")).toBe(1_500n);
    expect(feeMaxAmountOf(DEFAULT_RULE_CONFIG, "COP")).toBe(5_000_000n);
    expect(amountDifferenceLimitBpsOf(withOverrides({ amountDifferenceLimitBps: { USD: 25 } }), "USD")).toBe(25);
  });

  it("uses 0 for a missing currency and undefined for unset bps, including prototype names", () => {
    for (const currency of ["GBP", "constructor", "toString", "__proto__"]) {
      expect(amountDifferenceLimitOf(DEFAULT_RULE_CONFIG, currency)).toBe(0n);
      expect(feeMaxAmountOf(DEFAULT_RULE_CONFIG, currency)).toBe(0n);
      expect(amountDifferenceLimitBpsOf(DEFAULT_RULE_CONFIG, currency)).toBeUndefined();
    }
  });
});
