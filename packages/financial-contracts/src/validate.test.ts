import { describe, expect, it } from "vitest";
import {
  CalendarDateSchema,
  ManualDecisionSchema,
  MoneyCodec,
  MovementSchema,
  RuleConfigSchema,
  UtcTimestampSchema,
  encodeContract,
  isCalendarDate,
  isUtcTimestamp,
  parseContractJson,
  serializeContract,
  validate,
  type RuleConfig,
} from "./index.js";

// 2^53 + 1 cannot be represented exactly as a JavaScript number.
const ABOVE_2_53 = 9_007_199_254_740_993n;

const ruleConfigJson = {
  contractVersion: 1,
  version: 1,
  enabledRules: ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"],
  dateToleranceDays: 3,
  amountDifferenceLimit: { COP: "500000", USD: "500" },
  r3AutoAccept: false,
  maxCandidatesPerMovement: 20,
  feeKeywords: ["COMISION", "FEE", "4X1000"],
  feeMaxAmount: { COP: "5000000" },
  groupMatching: false,
};

const movementJson = {
  movementId: "BANK-abc123",
  accountScopeId: "DEMO-ACC-001",
  date: "2026-03-15",
  signedAmount: { minorUnits: "-9007199254740993", currency: "COP", scale: 2 },
  direction: "Outflow",
  originalAmountText: "-90071992547409.93",
  originalReference: "Fact. 001",
  normalizedReference: "FACT001",
  description: "Pago proveedor DEMO",
  originalValues: { amount: "-90071992547409.93", reference: "Fact. 001", note: "=SUM(A1)" },
  sourceRowNumber: 2,
};

const issueCodes = (result: { ok: boolean; issues?: readonly { code: string }[] }) =>
  result.ok ? [] : (result.issues ?? []).map((issue) => issue.code);

describe("MoneyCodec", () => {
  it("decodes base-10 strings to exact bigint, including values above 2^53", () => {
    const result = validate(MoneyCodec, { minorUnits: "9007199254740993", currency: "COP", scale: 2 });
    expect(result).toEqual({ ok: true, value: { minorUnits: ABOVE_2_53, currency: "COP", scale: 2 } });
  });

  it("rejects a JSON number in a minor-units field with MINOR_UNITS_NOT_STRING", () => {
    const result = validate(MoneyCodec, { minorUnits: 100, currency: "COP", scale: 2 });
    expect(result).toEqual({
      ok: false,
      issues: [{ path: "minorUnits", code: "MINOR_UNITS_NOT_STRING", message: expect.any(String) as string }],
    });
  });

  it("rejects non-canonical integer text", () => {
    for (const text of ["01", "-0", "1.5", "+1", " 1", "1e3", "", "1".repeat(39)]) {
      expect(issueCodes(validate(MoneyCodec, { minorUnits: text, currency: "COP", scale: 2 }))).toEqual(["MINOR_UNITS_INVALID"]);
    }
  });

  it("encodes bigint back to a string and survives JSON serialization unchanged", () => {
    const money = { minorUnits: -ABOVE_2_53, currency: "KWD", scale: 3 as const };
    expect(encodeContract(MoneyCodec, money)).toEqual({
      ok: true,
      value: { minorUnits: "-9007199254740993", currency: "KWD", scale: 3 },
    });
    const text = serializeContract(MoneyCodec, money);
    expect(text.ok).toBe(true);
    if (text.ok) expect(parseContractJson(MoneyCodec, text.value)).toEqual({ ok: true, value: money });
  });

  it("reports a missing field as REQUIRED", () => {
    expect(validate(MoneyCodec, { currency: "COP", scale: 2 })).toEqual({
      ok: false,
      issues: [{ path: "minorUnits", code: "REQUIRED", message: "Required value is missing" }],
    });
  });
});

describe("contract version pre-check", () => {
  it("accepts the supported version and decodes limits to bigint", () => {
    const result = validate(RuleConfigSchema, ruleConfigJson);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.amountDifferenceLimit).toEqual({ COP: 500000n, USD: 500n });
  });

  it("returns only UNSUPPORTED_CONTRACT_VERSION for a top-level contract with another version", () => {
    const result = validate(RuleConfigSchema, { ...ruleConfigJson, contractVersion: 2, dateToleranceDays: 99 });
    expect(result).toEqual({
      ok: false,
      issues: [{ path: "contractVersion", code: "UNSUPPORTED_CONTRACT_VERSION", message: expect.any(String) as string }],
    });
  });

  it("reports Rule_Config range violations with field paths", () => {
    const result = validate(RuleConfigSchema, {
      ...ruleConfigJson,
      dateToleranceDays: 32,
      maxCandidatesPerMovement: 1,
      amountDifferenceLimitBps: { COP: 10_001 },
      feeMaxAmount: { COP: "-1" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => [issue.path, issue.code])).toEqual(
        expect.arrayContaining([
          ["dateToleranceDays", "VALUE_OUT_OF_RANGE"],
          ["maxCandidatesPerMovement", "VALUE_OUT_OF_RANGE"],
          ["amountDifferenceLimitBps.COP", "VALUE_OUT_OF_RANGE"],
          ["feeMaxAmount.COP", "LIMIT_NEGATIVE"],
        ]),
      );
    }
  });

  it("round-trips a Rule_Config through JSON", () => {
    const parsed = validate(RuleConfigSchema, ruleConfigJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const config: RuleConfig = parsed.value;
    const text = serializeContract(RuleConfigSchema, config);
    expect(text.ok).toBe(true);
    if (text.ok) expect(parseContractJson(RuleConfigSchema, text.value)).toEqual({ ok: true, value: config });
  });
});

describe("calendar dates and timestamps", () => {
  it("accepts real days and rejects impossible ones", () => {
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2000-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("1900-02-29")).toBe(false);
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("2026-1-01")).toBe(false);
    expect(isCalendarDate("2026-01-01T00:00:00Z")).toBe(false);
    expect(issueCodes(validate(CalendarDateSchema, "2026-02-30"))).toEqual(["DATE_INVALID"]);
  });

  it("accepts ISO 8601 UTC timestamps only", () => {
    expect(isUtcTimestamp("2026-12-04T17:00:00.000Z")).toBe(true);
    expect(isUtcTimestamp("2026-12-04T17:00:00Z")).toBe(true);
    expect(isUtcTimestamp("2026-12-04T17:00:00-05:00")).toBe(false);
    expect(isUtcTimestamp("2026-12-04T24:00:00Z")).toBe(false);
    expect(isUtcTimestamp("2026-02-30T10:00:00Z")).toBe(false);
    expect(issueCodes(validate(UtcTimestampSchema, "2026-12-04"))).toEqual(["TIMESTAMP_INVALID"]);
  });
});

describe("movement and decision contracts", () => {
  it("keeps original values literally and amounts above 2^53 exactly", () => {
    const result = validate(MovementSchema, movementJson);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.signedAmount.minorUnits).toBe(-ABOVE_2_53);
      expect(result.value.originalValues["note"]).toBe("=SUM(A1)");
    }
  });

  it("rejects a Direction that contradicts the sign", () => {
    expect(issueCodes(validate(MovementSchema, { ...movementJson, direction: "Inflow" }))).toEqual(["DIRECTION_SIGN_MISMATCH"]);
  });

  it("rejects a __proto__ key instead of dropping it", () => {
    const input: unknown = JSON.parse(
      JSON.stringify({ ...movementJson, originalValues: { a: "1" } }).replace('"a":"1"', '"__proto__":"x","a":"1"'),
    );
    expect(validate(MovementSchema, input)).toEqual({
      ok: false,
      issues: [{ path: "originalValues.__proto__", code: "RESERVED_KEY", message: expect.any(String) as string }],
    });
  });

  it("checks Manual_Decision reason and target", () => {
    const decision = {
      contractVersion: 1,
      kind: "approve",
      matchId: "M-1",
      reason: "Amounts verified against the invoice",
      actor: "a".repeat(64),
      timestamp: "2026-12-04T12:00:00.000Z",
      expectedRunVersion: 0,
      idempotencyKey: "3f1c2a7e-8b4d-4c6e-9a1f-2b3c4d5e6f70",
    };
    expect(validate(ManualDecisionSchema, decision).ok).toBe(true);
    expect(issueCodes(validate(ManualDecisionSchema, { ...decision, reason: "   " }))).toEqual(["REASON_INVALID"]);
    expect(issueCodes(validate(ManualDecisionSchema, { ...decision, reason: "x".repeat(501) }))).toEqual(["REASON_INVALID"]);
    expect(issueCodes(validate(ManualDecisionSchema, { ...decision, matchId: undefined }))).toEqual(["DECISION_TARGET_INVALID"]);
  });

  it("reports malformed JSON as JSON_INVALID without throwing", () => {
    expect(issueCodes(parseContractJson(MoneyCodec, "{"))).toEqual(["JSON_INVALID"]);
  });
});
