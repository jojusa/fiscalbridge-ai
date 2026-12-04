import { describe, expect, it } from "vitest";
import type { Scale } from "@fiscalbridge/financial-contracts";
import { MAX_AMOUNT_TEXT_LENGTH, MAX_INTEGER_DIGITS, parseAmount, type AmountFormat } from "./amount.js";

const DOT: AmountFormat = { decimal: ".", thousands: "" };
const DOT_COMMA: AmountFormat = { decimal: ".", thousands: "," };
const COMMA: AmountFormat = { decimal: ",", thousands: "" };
const COMMA_DOT: AmountFormat = { decimal: ",", thousands: "." };
const COMMA_SPACE: AmountFormat = { decimal: ",", thousands: " " };

const value = (minorUnits: bigint, negative = minorUnits < 0n) => ({ ok: true, value: { minorUnits, negative } });
const error = (code: string) => ({ ok: false, error: code });

describe("parseAmount", () => {
  it.each<[string, AmountFormat, Scale, bigint]>([
    ["1234.56", DOT, 2, 123456n],
    ["-1234.56", DOT, 2, -123456n],
    ["1234.5", DOT, 2, 123450n],
    ["1234", DOT, 2, 123400n],
    ["1,234,567.89", DOT_COMMA, 2, 123456789n],
    ["1234567.89", DOT_COMMA, 2, 123456789n],
    ["1.234.567,89", COMMA_DOT, 2, 123456789n],
    ["1234567,89", COMMA_DOT, 2, 123456789n],
    ["1 234 567,89", COMMA_SPACE, 2, 123456789n],
    ["12,5", COMMA, 2, 1250n],
    ["  42.00\t", DOT, 2, 4200n],
    ["0.01", DOT, 2, 1n],
    ["007.5", DOT, 2, 750n],
  ])("parses %j with %o at Scale %i", (text, format, scale, expected) => {
    expect(parseAmount(text, format, scale)).toEqual(value(expected));
  });

  it("handles Scale 0 and Scale 3 currencies", () => {
    expect(parseAmount("5000", DOT, 0)).toEqual(value(5000n));
    expect(parseAmount("5000.5", DOT, 0)).toEqual(error("PRECISION_EXCEEDS_SCALE"));
    expect(parseAmount("1.500", DOT, 3)).toEqual(value(1500n));
    expect(parseAmount("1.5", DOT, 3)).toEqual(value(1500n));
    expect(parseAmount("1.5001", DOT, 3)).toEqual(error("PRECISION_EXCEEDS_SCALE"));
  });

  it("keeps amounts above 2^53 minor units exact", () => {
    // 2^53 = 9007199254740992; as minor units at Scale 2 this is 90071992547409.92
    expect(parseAmount("90071992547409.93", DOT, 2)).toEqual(value(9007199254740993n));
    expect(parseAmount("-90,071,992,547,409.93", DOT_COMMA, 2)).toEqual(value(-9007199254740993n));
  });

  it("accepts the maximum amount and rejects one more integer digit", () => {
    expect(MAX_INTEGER_DIGITS).toBe(15);
    expect(parseAmount("999999999999999.9999", DOT, 4)).toEqual(value(9999999999999999999n));
    expect(parseAmount("-999.999.999.999.999,99", COMMA_DOT, 2)).toEqual(value(-99999999999999999n));
    expect(parseAmount("1000000000000000", DOT, 0)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
  });

  it("does not count leading zeros as significant integer digits", () => {
    expect(parseAmount(`0000${"9".repeat(15)}`, DOT, 0)).toEqual(value(999999999999999n));
    expect(parseAmount(`0000${"9".repeat(16)}`, DOT, 0)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
  });

  it("accepts 40 characters after trimming and rejects 41", () => {
    expect(MAX_AMOUNT_TEXT_LENGTH).toBe(40);
    const forty = `${"0".repeat(37)}1.5`;
    expect(forty).toHaveLength(40);
    expect(parseAmount(forty, DOT, 2)).toEqual(value(150n));
    expect(parseAmount(`   ${forty}   `, DOT, 2)).toEqual(value(150n));
    expect(parseAmount(`0${forty}`, DOT, 2)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
  });

  it("reports a leading minus, including for zero", () => {
    expect(parseAmount("-5", DOT, 2)).toEqual(value(-500n, true));
    expect(parseAmount("5", DOT, 2)).toEqual(value(500n, false));
    expect(parseAmount("-0.00", DOT, 2)).toEqual(value(0n, true));
    expect(parseAmount("0", DOT, 2)).toEqual(value(0n, false));
  });

  it("treats separator-ambiguous inputs by the configured separators only", () => {
    // `.` is not configured when decimal is `,` and there is no thousands separator.
    expect(parseAmount("1.234", COMMA, 2)).toEqual(error("AMOUNT_FORMAT_INVALID"));
    // With thousands `,` the group after the separator needs exactly 3 digits.
    expect(parseAmount("1,23", DOT_COMMA, 2)).toEqual(error("AMOUNT_FORMAT_INVALID"));
    // The same text is a thousands-grouped integer or a decimal depending on the profile.
    expect(parseAmount("1.234", COMMA_DOT, 2)).toEqual(value(123400n));
    expect(parseAmount("1.234", DOT, 3)).toEqual(value(1234n));
    expect(parseAmount("1,234", COMMA, 2)).toEqual(error("PRECISION_EXCEEDS_SCALE"));
  });

  it.each<[string, AmountFormat]>([
    ["", DOT],
    ["   ", DOT],
    ["-", DOT],
    ["+5", DOT],
    ["--5", DOT],
    ["- 5", DOT],
    ["5-", DOT],
    [".5", DOT],
    ["5.", DOT],
    ["1.2.3", DOT],
    ["1e5", DOT],
    ["$100", DOT],
    ["100 USD", DOT],
    ["1 234", DOT],
    ["1\u00a0234,00", COMMA_SPACE],
    ["1,234", DOT],
    ["12,34,567", DOT_COMMA],
    ["1234,567", DOT_COMMA],
    [",123", DOT_COMMA],
    ["1,,234", DOT_COMMA],
    ["1,234,", DOT_COMMA],
    ["1,234.5,6", DOT_COMMA],
    ["1.234,5.6", COMMA_DOT],
    ["١٢٣", DOT],
    ["１２３", DOT],
    ["(100.00)", DOT],
  ])("rejects %j with %o as AMOUNT_FORMAT_INVALID", (text, format) => {
    expect(parseAmount(text, format, 2)).toEqual(error("AMOUNT_FORMAT_INVALID"));
  });

  it("checks format before range and range before precision", () => {
    expect(parseAmount("x".repeat(41), DOT, 2)).toEqual(error("AMOUNT_FORMAT_INVALID"));
    expect(parseAmount(`${"9".repeat(16)}.123`, DOT, 2)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
    expect(parseAmount(`${"0".repeat(36)}1.123`, DOT, 2)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
  });

  it("rejects a format whose decimal and thousands separators are equal", () => {
    expect(parseAmount("1.000", { decimal: ".", thousands: "." }, 2)).toEqual(error("FORMAT_PROFILE_INVALID"));
    expect(parseAmount("1,000", { decimal: ",", thousands: "," }, 2)).toEqual(error("FORMAT_PROFILE_INVALID"));
  });

  it("returns an error instead of throwing for long adversarial text", () => {
    expect(parseAmount("1".repeat(100_000), DOT, 2)).toEqual(error("AMOUNT_OUT_OF_RANGE"));
    expect(parseAmount(",".repeat(100_000), DOT_COMMA, 2)).toEqual(error("AMOUNT_FORMAT_INVALID"));
  });
});
