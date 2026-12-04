import { formatMinorUnits, type Money } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { formatAmountForDisplay, formatMoneyForDisplay } from "./amount";

describe("formatAmountForDisplay", () => {
  it.each([
    ["0", "0"],
    ["5", "5"],
    ["999", "999"],
    ["1000", "1,000"],
    ["123456", "123,456"],
    ["1234567", "1,234,567"],
    ["0.05", "0.05"],
    ["12345.67", "12,345.67"],
    ["-12345.67", "-12,345.67"],
    ["-1", "-1"],
    ["-999.999", "-999.999"],
    ["1234.500", "1,234.500"],
  ])("formats %s as %s in en", (input, expected) => {
    expect(formatAmountForDisplay(input, { locale: "en" })).toBe(expected);
  });

  it("keeps every digit of amounts above 2^53 minor units", () => {
    const minorUnits = 2n ** 53n + 1n; // 9007199254740993, not representable as a JS number
    expect(formatAmountForDisplay(formatMinorUnits(minorUnits, 2))).toBe("90,071,992,547,409.93");
    expect(formatAmountForDisplay(formatMinorUnits(-minorUnits, 0))).toBe("-9,007,199,254,740,993");
    // Largest absolute value within Amount_Text_Limits at Scale 4: 10^19 - 1 minor units.
    expect(formatAmountForDisplay(formatMinorUnits(10n ** 19n - 1n, 4))).toBe("999,999,999,999,999.9999");
  });

  it("formats Scale 0 and Scale 3 values from formatMinorUnits", () => {
    expect(formatAmountForDisplay(formatMinorUnits(1234567n, 0))).toBe("1,234,567");
    expect(formatAmountForDisplay(formatMinorUnits(-1234567n, 3))).toBe("-1,234.567");
  });

  it("never shows a minus sign for zero", () => {
    expect(formatAmountForDisplay("-0.00")).toBe("0.00");
  });

  it.each(["", "-", "1.", ".5", "1,000", "1e5", " 1", "+1", "NaN", "1.2.3", "--1"])(
    "rejects the non-canonical input %j",
    (input) => {
      expect(() => formatAmountForDisplay(input)).toThrow(TypeError);
    },
  );
});

describe("formatMoneyForDisplay", () => {
  it("formats a Money value at its own Scale", () => {
    const money: Money = { minorUnits: -123456789012345678n, currency: "COP", scale: 2 };
    expect(formatMoneyForDisplay(money)).toBe("-1,234,567,890,123,456.78");
  });

  it("formats a Scale 3 currency (KWD)", () => {
    const money: Money = { minorUnits: 1500n, currency: "KWD", scale: 3 };
    expect(formatMoneyForDisplay(money)).toBe("1.500");
  });
});
