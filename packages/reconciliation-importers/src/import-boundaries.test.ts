import { ROW_ERROR_CODES, type ImportProfile, type ImportResult, type RowErrorCode } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES } from "./csv/decode.js";
import { MAX_DATA_ROWS } from "./csv/parse.js";
import { importCsv, type FileErrorCode } from "./import.js";
import { defaultBankProfile, defaultLedgerProfile } from "./profile.js";

/**
 * Importer boundary suite (task 4.10; Requirements 18.4, 5.7, 5.8, 5.15).
 *
 * Every case goes through the public `importCsv` entry: bytes in, then either
 * an Import_Result (accepted movements plus Row_Errors) or a whole-import error
 * code. Amounts are asserted as exact bigint Minor_Units next to the
 * Original_Amount_Text, and every Import_Result is checked for
 * total = accepted + rejected. Data is synthetic (`DEMO-` scope).
 *
 * The suite records every row-level and whole-import code it observes; the
 * final test asserts that each code of Requirement 5 was reached at least once.
 */

const SCOPE = "DEMO-ACC-001";
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const csv = (...lines: string[]): Uint8Array => utf8(lines.join("\n"));

const seenRowCodes = new Set<RowErrorCode>();
const seenFileCodes = new Set<FileErrorCode>();

type Format = ImportProfile["format"];
const format = (overrides: Partial<Format>): Format => ({ delimiter: ",", decimal: ".", thousands: "", dateFormat: "YYYY-MM-DD", ...overrides });

const BANK_HEADER = "date,amount,currency,reference,description,external_id";
const LEDGER_HEADER = "date,debit,credit,currency,reference,description";
const TYPE_HEADER = "date,amount,type,currency,reference,description";

function signedProfile(overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    ...defaultBankProfile({
      date: "date",
      amount: "amount",
      currency: "currency",
      reference: "reference",
      description: "description",
      externalId: "external_id",
    }),
    ...overrides,
  };
}

function debitCreditProfile(overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    ...defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", currency: "currency", reference: "reference", description: "description" }),
    ...overrides,
  };
}

function typeProfile(signOverrides: Partial<ImportProfile["sign"]> = {}, overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    ...defaultBankProfile({ date: "date", amount: "amount", movementType: "type", currency: "currency", reference: "reference", description: "description" }),
    layout: "Absolute_With_Type",
    sign: { invertSign: false, inflowColumn: "credit", inflowTypeValues: ["IN", "Deposit"], outflowTypeValues: ["OUT"], ...signOverrides },
    ...overrides,
  };
}

/** Imports and asserts the count invariants (Requirement 5.12, financial invariant 4). */
function imported(bytes: Uint8Array, profile: ImportProfile): ImportResult {
  const result = importCsv(bytes, profile, SCOPE);
  if (!result.ok) throw new Error(`importCsv failed: ${result.error}`);
  const value = result.value;
  expect(value.totalRows).toBe(value.acceptedRows + value.rejectedRows);
  expect(value.acceptedRows).toBe(value.movements.length);
  expect(new Set(value.rowErrors.map((e) => e.rowNumber)).size).toBe(value.rejectedRows);
  for (const error of value.rowErrors) seenRowCodes.add(error.code);
  return value;
}

/** Imports expecting a whole-import error and returns its code. */
function fileError(bytes: Uint8Array, profile: unknown): FileErrorCode | "OK" {
  const result = importCsv(bytes, profile as ImportProfile, SCOPE);
  if (result.ok) return "OK";
  seenFileCodes.add(result.error);
  return result.error;
}

/** `[row, column, code]` per Row_Error, column `null` when the error has none. */
const errorsOf = (result: ImportResult): [number, string | null, RowErrorCode][] =>
  result.rowErrors.map((e) => [e.rowNumber, e.column ?? null, e.code]);

/** `[row, minorUnits, currency, scale, direction, originalAmountText]` per accepted movement. */
const amountsOf = (result: ImportResult): [number, bigint, string, number, string, string][] =>
  result.movements.map((m) => [m.sourceRowNumber, m.signedAmount.minorUnits, m.signedAmount.currency, m.signedAmount.scale, m.direction, m.originalAmountText]);

// ------------------------------------------------------------------ amounts

describe("boundary: amount limits (Signed_Column, COP scale 2)", () => {
  const text40 = `-${"0".repeat(21)}999999999999999.99`;
  const text41 = `-${"0".repeat(22)}999999999999999.99`;

  it("builds 40- and 41-character amount texts", () => {
    expect([text40.length, text41.length]).toEqual([40, 41]);
  });

  it("accepts the maximum amount, a 40-character text and values above 2^53 exactly", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        "2026-03-01,999999999999999.99,COP,MAX-1,Max inflow,",
        "2026-03-01,-999999999999999.99,COP,MAX-2,Max outflow,",
        `2026-03-01,${text40},COP,LEN-40,Forty characters,`,
        "2026-03-01,90071992547409.93,COP,BIG-1,Two to the 53 plus one,",
        "2026-03-01,-90071992547409.92,COP,BIG-2,Minus two to the 53,",
        "2026-03-01,-0.01,COP,NEG-1,Smallest outflow,",
        "2026-03-01,  12.50 ,COP,PAD-1,Padded cell,",
      ),
      signedProfile(),
    );
    expect(result.rowErrors).toEqual([]);
    expect(amountsOf(result)).toEqual([
      [2, 99999999999999999n, "COP", 2, "Inflow", "999999999999999.99"],
      [3, -99999999999999999n, "COP", 2, "Outflow", "-999999999999999.99"],
      [4, -99999999999999999n, "COP", 2, "Outflow", text40],
      [5, 9007199254740993n, "COP", 2, "Inflow", "90071992547409.93"],
      [6, -9007199254740992n, "COP", 2, "Outflow", "-90071992547409.92"],
      [7, -1n, "COP", 2, "Outflow", "-0.01"],
      [8, 1250n, "COP", 2, "Inflow", "  12.50 "],
    ]);
    expect(2n ** 53n).toBe(9007199254740992n);
    expect(result.movements[2]?.originalValues.amount).toBe(text40);
  });

  it("rejects a 41-character text, a 16th integer digit, excess precision and zero", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        `2026-03-01,${text41},COP,LEN-41,Forty-one characters,`,
        "2026-03-01,1000000000000000,COP,OVR-1,Sixteen integer digits,",
        "2026-03-01,1.234,COP,PREC-1,Three decimals,",
        "2026-03-01,0,COP,ZERO-1,Zero,",
        "2026-03-01,-0.00,COP,ZERO-2,Negative zero,",
        "2026-03-01,10,COP,OK-1,Valid row,",
      ),
      signedProfile(),
    );
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([6, 1, 5]);
    expect(errorsOf(result)).toEqual([
      [2, "amount", "AMOUNT_OUT_OF_RANGE"],
      [3, "amount", "AMOUNT_OUT_OF_RANGE"],
      [4, "amount", "PRECISION_EXCEEDS_SCALE"],
      [5, "amount", "AMOUNT_ZERO"],
      [6, "amount", "AMOUNT_ZERO"],
    ]);
    expect(result.rowErrors.map((e) => e.originalValue)).toEqual([text41, "1000000000000000", "1.234", "0", "-0.00"]);
  });

  it.each([["$10"], ["+10"], ["1e3"], ["10,5"], ["1 000"], ["10."], [".5"], ["--1"], ["1-"], ["١٢"]])(
    "rejects %j with AMOUNT_FORMAT_INVALID under the Default_Format_Profile",
    (amount) => {
      const result = imported(csv(BANK_HEADER, `2026-03-01,"${amount}",COP,BAD-1,Bad amount,`), signedProfile());
      expect(errorsOf(result)).toEqual([[2, "amount", "AMOUNT_FORMAT_INVALID"]]);
      expect(result.rowErrors[0]?.originalValue).toBe(amount);
    },
  );
});

describe("boundary: Scale 0 (JPY) and Scale 3 (KWD)", () => {
  it("composes exact minor units at the currency scale", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        "2026-03-01,1500,JPY,JPY-1,Yen,",
        "2026-03-01,999999999999999,JPY,JPY-2,Yen maximum,",
        "2026-03-01,1500.5,JPY,JPY-3,Yen with fraction,",
        "2026-03-01,1500.0,JPY,JPY-4,Yen with zero fraction,",
        "2026-03-01,1.5,KWD,KWD-1,Dinar one digit,",
        "2026-03-01,-0.001,KWD,KWD-2,Dinar smallest,",
        "2026-03-01,999999999999999.999,KWD,KWD-3,Dinar maximum,",
        "2026-03-01,1.2345,KWD,KWD-4,Dinar four digits,",
      ),
      signedProfile(),
    );
    expect(amountsOf(result)).toEqual([
      [2, 1500n, "JPY", 0, "Inflow", "1500"],
      [3, 999999999999999n, "JPY", 0, "Inflow", "999999999999999"],
      [6, 1500n, "KWD", 3, "Inflow", "1.5"],
      [7, -1n, "KWD", 3, "Outflow", "-0.001"],
      [8, 999999999999999999n, "KWD", 3, "Inflow", "999999999999999.999"],
    ]);
    expect(errorsOf(result)).toEqual([
      [4, "amount", "PRECISION_EXCEEDS_SCALE"],
      [5, "amount", "PRECISION_EXCEEDS_SCALE"],
      [9, "amount", "PRECISION_EXCEEDS_SCALE"],
    ]);
  });
});

describe("boundary: separator-ambiguous amounts per Format_Profile", () => {
  it("decimal ',' with no thousands separator: `1.234` is invalid", () => {
    const result = imported(
      csv("date;amount;currency;reference;description;external_id", "2026-03-01;1.234;COP;A;x;", "2026-03-01;1234,56;COP;B;x;", "2026-03-01;1234;COP;C;x;"),
      signedProfile({ format: format({ delimiter: ";", decimal: ",", thousands: "" }) }),
    );
    expect(errorsOf(result)).toEqual([[2, "amount", "AMOUNT_FORMAT_INVALID"]]);
    expect(amountsOf(result).map(([row, minor]) => [row, minor])).toEqual([
      [3, 123456n],
      [4, 123400n],
    ]);
  });

  it("thousands ',' with decimal '.': `1,23` is invalid, groups must have 3 digits", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        '2026-03-01,"1,23",COP,A,x,',
        '2026-03-01,"1,234.56",COP,B,x,',
        "2026-03-01,1234.56,COP,C,x,",
        '2026-03-01,"12,34,567",COP,D,x,',
        '2026-03-01,"1,234,567",COP,E,x,',
        '2026-03-01,"1234,567",COP,F,x,',
      ),
      signedProfile({ format: format({ thousands: "," }) }),
    );
    expect(errorsOf(result)).toEqual([
      [2, "amount", "AMOUNT_FORMAT_INVALID"],
      [5, "amount", "AMOUNT_FORMAT_INVALID"],
      [7, "amount", "AMOUNT_FORMAT_INVALID"],
    ]);
    expect(amountsOf(result).map(([row, minor, , , , text]) => [row, minor, text])).toEqual([
      [3, 123456n, "1,234.56"],
      [4, 123456n, "1234.56"],
      [6, 123456700n, "1,234,567"],
    ]);
  });

  it("thousands '.' with decimal ',': `1.234` is one thousand two hundred thirty-four", () => {
    const result = imported(
      csv("date;amount;currency;reference;description;external_id", "2026-03-01;1.234;COP;A;x;", "2026-03-01;1.234.567,89;COP;B;x;", "2026-03-01;1,234.56;COP;C;x;"),
      signedProfile({ format: format({ delimiter: ";", decimal: ",", thousands: "." }) }),
    );
    expect(amountsOf(result).map(([row, minor]) => [row, minor])).toEqual([
      [2, 123400n],
      [3, 123456789n],
    ]);
    expect(errorsOf(result)).toEqual([[4, "amount", "AMOUNT_FORMAT_INVALID"]]);
  });

  it("thousands space with decimal ','", () => {
    const result = imported(
      csv("date;amount;currency;reference;description;external_id", "2026-03-01;1 234 567,89;COP;A;x;", "2026-03-01;1234 567;COP;B;x;"),
      signedProfile({ format: format({ delimiter: ";", decimal: ",", thousands: " " }) }),
    );
    expect(amountsOf(result).map(([row, minor]) => [row, minor])).toEqual([[2, 123456789n]]);
    expect(errorsOf(result)).toEqual([[3, "amount", "AMOUNT_FORMAT_INVALID"]]);
  });

  it.each<[string, Partial<Format>]>([
    ["decimal equals thousands ','", { decimal: ",", thousands: "," }],
    ["decimal equals thousands '.'", { decimal: ".", thousands: "." }],
  ])("rejects the whole import when %s with FORMAT_PROFILE_INVALID", (_label, overrides) => {
    expect(fileError(csv(BANK_HEADER, "2026-03-01,10,COP,A,x,"), signedProfile({ format: format(overrides) }))).toBe("FORMAT_PROFILE_INVALID");
  });
});

// ------------------------------------------------------------------ dates

describe("boundary: dates per date format", () => {
  // Each case: the date cell and either the accepted `YYYY-MM-DD` date or the Row_Error code on the date column.
  it.each<[Format["dateFormat"], [string, string][]]>([
    [
      "YYYY-MM-DD",
      [
        ["2028-02-29", "2028-02-29"],
        ["2000-02-29", "2000-02-29"],
        ["2026-02-29", "DATE_INVALID"],
        ["2100-02-29", "DATE_INVALID"],
        ["2026-02-30", "DATE_INVALID"],
        ["2026-13-01", "DATE_INVALID"],
        ["2026-3-1", "DATE_INVALID"],
        ["01/03/2026", "DATE_INVALID"],
        ["", "REQUIRED_VALUE_MISSING"],
      ],
    ],
    [
      "DD/MM/YYYY",
      [
        ["29/02/2028", "2028-02-29"],
        ["31/12/2026", "2026-12-31"],
        ["29/02/2026", "DATE_INVALID"],
        ["31/04/2026", "DATE_INVALID"],
        ["12/31/2026", "DATE_INVALID"],
        ["2026-12-31", "DATE_INVALID"],
      ],
    ],
    [
      "MM/DD/YYYY",
      [
        ["02/29/2028", "2028-02-29"],
        ["12/31/2026", "2026-12-31"],
        ["02/29/2026", "DATE_INVALID"],
        ["02/30/2026", "DATE_INVALID"],
        ["31/12/2026", "DATE_INVALID"],
      ],
    ],
  ])("%s", (dateFormat, cases) => {
    const lines = cases.map(([date], index) => `${date},10,COP,D-${String(index)},Date case,`);
    const result = imported(csv(BANK_HEADER, ...lines), signedProfile({ format: format({ dateFormat }) }));
    const outcome = (row: number): string | undefined =>
      result.movements.find((m) => m.sourceRowNumber === row)?.date ?? result.rowErrors.find((e) => e.rowNumber === row && e.column === "date")?.code;
    expect(cases.map((_, index) => outcome(index + 2))).toEqual(cases.map(([, expected]) => expected));
    expect(result.totalRows).toBe(cases.length);
  });
});

// ------------------------------------------------------------------ layouts and sign conventions

describe("boundary: Signed_Column with Invert_Sign", () => {
  const bytes = csv(BANK_HEADER, "2026-03-01,100,COP,S-1,Inflow text,", "2026-03-01,-100,COP,S-2,Outflow text,");

  it("Invert_Sign false keeps the sign", () => {
    expect(amountsOf(imported(bytes, signedProfile()))).toEqual([
      [2, 10000n, "COP", 2, "Inflow", "100"],
      [3, -10000n, "COP", 2, "Outflow", "-100"],
    ]);
  });

  it("Invert_Sign true negates the value and keeps Original_Amount_Text", () => {
    const profile = signedProfile();
    expect(amountsOf(imported(bytes, { ...profile, sign: { ...profile.sign, invertSign: true } }))).toEqual([
      [2, -10000n, "COP", 2, "Outflow", "100"],
      [3, 10000n, "COP", 2, "Inflow", "-100"],
    ]);
  });
});

describe("boundary: Debit_Credit_Columns", () => {
  const bytes = csv(
    LEDGER_HEADER,
    "2026-03-01,250.00,,COP,L-1,Debit only",
    "2026-03-01,,75.5,COP,L-2,Credit only",
    "2026-03-01,0,40,COP,L-3,Zero debit is not filled",
    "2026-03-01,10,20,COP,L-4,Both filled",
    "2026-03-01,,,COP,L-5,Both empty",
    "2026-03-01,0.00,,COP,L-6,Zero only",
    "2026-03-01,-5,,COP,L-7,Negative debit",
    "2026-03-01,abc,,COP,L-8,Bad debit",
    "2026-03-01,,-0.5,COP,L-9,Negative credit",
  );
  const expectedErrors: [number, string | null, RowErrorCode][] = [
    [5, "debit", "DEBIT_CREDIT_BOTH_FILLED"],
    [5, "credit", "DEBIT_CREDIT_BOTH_FILLED"],
    [6, "debit", "DEBIT_CREDIT_BOTH_EMPTY"],
    [6, "credit", "DEBIT_CREDIT_BOTH_EMPTY"],
    [7, "debit", "AMOUNT_ZERO"],
    [8, "debit", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
    [9, "debit", "AMOUNT_FORMAT_INVALID"],
    [10, "credit", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
  ];

  it("debit is the Inflow column (Default_Ledger_Profile)", () => {
    const result = imported(bytes, debitCreditProfile());
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([9, 3, 6]);
    expect(amountsOf(result)).toEqual([
      [2, 25000n, "COP", 2, "Inflow", "250.00"],
      [3, -7550n, "COP", 2, "Outflow", "75.5"],
      [4, -4000n, "COP", 2, "Outflow", "40"],
    ]);
    expect(errorsOf(result)).toEqual(expectedErrors);
  });

  it("credit is the Inflow column (Default_Bank_Profile switched to Debit_Credit_Columns)", () => {
    const bank = defaultBankProfile({ date: "date", debit: "debit", credit: "credit", currency: "currency", reference: "reference", description: "description" });
    const result = imported(bytes, { ...bank, layout: "Debit_Credit_Columns" });
    expect(amountsOf(result)).toEqual([
      [2, -25000n, "COP", 2, "Outflow", "250.00"],
      [3, 7550n, "COP", 2, "Inflow", "75.5"],
      [4, 4000n, "COP", 2, "Inflow", "40"],
    ]);
    expect(errorsOf(result)).toEqual(expectedErrors);
  });
});

describe("boundary: Absolute_With_Type", () => {
  it("derives the sign from trimmed, case-folded type values", () => {
    const result = imported(
      csv(
        TYPE_HEADER,
        "2026-03-01,100,IN,COP,A-1,Inflow type",
        "2026-03-01,100, deposit ,COP,A-2,Folded inflow type",
        "2026-03-01,100,out,COP,A-3,Outflow type",
        "2026-03-01,100,TRANSFER,COP,A-4,Unknown type",
        "2026-03-01,-100,OUT,COP,A-5,Negative absolute amount",
        "2026-03-01,100,,COP,A-6,Missing type",
        "2026-03-01,,IN,COP,A-7,Missing amount",
      ),
      typeProfile(),
    );
    expect(amountsOf(result)).toEqual([
      [2, 10000n, "COP", 2, "Inflow", "100"],
      [3, 10000n, "COP", 2, "Inflow", "100"],
      [4, -10000n, "COP", 2, "Outflow", "100"],
    ]);
    expect(errorsOf(result)).toEqual([
      [5, "type", "UNKNOWN_MOVEMENT_TYPE"],
      [6, "amount", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
      [7, "type", "REQUIRED_VALUE_MISSING"],
      [8, "amount", "REQUIRED_VALUE_MISSING"],
    ]);
  });

  it.each<[string, Partial<ImportProfile["sign"]>]>([
    ["empty Outflow_Type_Values", { outflowTypeValues: [] }],
    ["empty Inflow_Type_Values", { inflowTypeValues: [] }],
    ["lists sharing a value after trim and case-fold", { inflowTypeValues: ["IN"], outflowTypeValues: [" in ", "OUT"] }],
  ])("rejects %s with IMPORT_PROFILE_INVALID", (_label, sign) => {
    expect(fileError(csv(TYPE_HEADER, "2026-03-01,100,IN,COP,A-1,x"), typeProfile(sign))).toBe("IMPORT_PROFILE_INVALID");
  });
});

describe("boundary: MAPPING_INCOMPLETE per Amount_Layout", () => {
  it.each<[string, ImportProfile]>([
    ["no date", signedProfile({ mapping: { amount: "amount", reference: "reference" } })],
    ["Signed_Column without amount", signedProfile({ mapping: { date: "date", reference: "reference" } })],
    ["Debit_Credit_Columns without credit", debitCreditProfile({ mapping: { date: "date", debit: "debit", reference: "reference" } })],
    ["Absolute_With_Type without movement_type", typeProfile({}, { mapping: { date: "date", amount: "amount", reference: "reference" } })],
    ["neither reference nor description", signedProfile({ mapping: { date: "date", amount: "amount", currency: "currency" } })],
  ])("%s", (_label, profile) => {
    expect(fileError(csv(BANK_HEADER, "2026-03-01,10,COP,A,x,"), profile)).toBe("MAPPING_INCOMPLETE");
  });
});

// ------------------------------------------------------------------ remaining row codes and precedence

describe("boundary: row-level codes and precedence", () => {
  it("ragged rows get only COLUMN_COUNT_MISMATCH", () => {
    const result = imported(
      csv(BANK_HEADER, "2026-03-01,10,COP,R-1,Short row", "2026-03-01,10,COP,R-2,Long row,,extra", "2026-02-30,abc,COP", "2026-03-01,10,COP,R-4,Valid,"),
      signedProfile(),
    );
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([4, 1, 3]);
    expect(errorsOf(result)).toEqual([
      [2, null, "COLUMN_COUNT_MISMATCH"],
      [3, null, "COLUMN_COUNT_MISMATCH"],
      [4, null, "COLUMN_COUNT_MISMATCH"],
    ]);
  });

  it("reports one error per affected column in header order, identically on re-import", () => {
    const bytes = csv(BANK_HEADER, "2026-02-30,abc,COP, , ,");
    const first = imported(bytes, signedProfile());
    expect(errorsOf(first)).toEqual([
      [2, "date", "DATE_INVALID"],
      [2, "amount", "AMOUNT_FORMAT_INVALID"],
      [2, "reference", "REQUIRED_VALUE_MISSING"],
      [2, "description", "REQUIRED_VALUE_MISSING"],
    ]);
    expect(imported(bytes, signedProfile()).rowErrors).toEqual(first.rowErrors);
  });

  it("accepts a row with only a reference or only a description", () => {
    const result = imported(csv(BANK_HEADER, "2026-03-01,10,COP,REF-ONLY,,", "2026-03-01,11,COP,,Description only,"), signedProfile());
    expect(result.rowErrors).toEqual([]);
    expect(result.movements.map((m) => [m.originalReference, m.normalizedReference, m.description])).toEqual([
      ["REF-ONLY", "REFONLY", ""],
      ["", "", "Description only"],
    ]);
  });

  it("marks every row sharing an External_ID with DUPLICATE_EXTERNAL_ID", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        "2026-03-01,10,COP,E-1,First,DEMO-TX-9",
        "2026-03-01,11,COP,E-2,Second, DEMO-TX-9",
        "2026-02-30,12,COP,E-3,Third with bad date,DEMO-TX-9",
        "2026-03-01,13,COP,E-4,Unique,DEMO-TX-10",
      ),
      signedProfile(),
    );
    expect(errorsOf(result)).toEqual([
      [2, "external_id", "DUPLICATE_EXTERNAL_ID"],
      [3, "external_id", "DUPLICATE_EXTERNAL_ID"],
      [4, "date", "DATE_INVALID"],
      [4, "external_id", "DUPLICATE_EXTERNAL_ID"],
    ]);
    expect(result.movements.map((m) => [m.sourceRowNumber, m.externalId])).toEqual([[5, "DEMO-TX-10"]]);
  });
});

describe("boundary: mixed currencies in one file", () => {
  it("takes each Scale from the Currency_Table and rejects unsupported currencies", () => {
    const result = imported(
      csv(
        BANK_HEADER,
        "2026-03-01,10.50,COP,M-1,Pesos,",
        "2026-03-01,10.50,usd,M-2,Dollars lower case,",
        "2026-03-01,-3.2,EUR,M-3,Euros,",
        "2026-03-01,1050,JPY,M-4,Yen,",
        "2026-03-01,10.500,KWD,M-5,Dinars,",
        "2026-03-01,7,,M-6,Default currency,",
        "2026-03-01,10.5,JPY,M-7,Yen with fraction,",
        "2026-03-01,10.50,GBP,M-8,Unsupported currency,",
      ),
      signedProfile(),
    );
    expect(amountsOf(result)).toEqual([
      [2, 1050n, "COP", 2, "Inflow", "10.50"],
      [3, 1050n, "USD", 2, "Inflow", "10.50"],
      [4, -320n, "EUR", 2, "Outflow", "-3.2"],
      [5, 1050n, "JPY", 0, "Inflow", "1050"],
      [6, 10500n, "KWD", 3, "Inflow", "10.500"],
      [7, 700n, "COP", 2, "Inflow", "7"],
    ]);
    expect(errorsOf(result)).toEqual([
      [8, "amount", "PRECISION_EXCEEDS_SCALE"],
      [9, "currency", "CURRENCY_UNSUPPORTED"],
    ]);
    expect(result.rowErrors[1]?.originalValue).toBe("GBP");
    expect(result.warnings).toEqual([]);
  });
});

// ------------------------------------------------------------------ file level

describe("boundary: CSV structure", () => {
  it("strips a byte order mark before the header", () => {
    const result = imported(new Uint8Array([0xef, 0xbb, 0xbf, ...csv(BANK_HEADER, "2026-03-01,10,COP,B-1,With BOM,")]), signedProfile());
    expect(Object.keys(result.movements[0]?.originalValues ?? {})).toEqual(BANK_HEADER.split(","));
    expect(result.movements[0]?.date).toBe("2026-03-01");
  });

  it.each<[string, Uint8Array]>([
    ["zero bytes", new Uint8Array(0)],
    ["only a byte order mark", new Uint8Array([0xef, 0xbb, 0xbf])],
    ["only blank lines", utf8("\r\n\n   \n\t\n")],
    ["a header without data rows", csv(BANK_HEADER)],
    ["a header followed by blank lines", csv(BANK_HEADER, "", "  ", "")],
    ["a BOM and a header only", new Uint8Array([0xef, 0xbb, 0xbf, ...csv(BANK_HEADER)])],
  ])("rejects %s with EMPTY_FILE", (_label, bytes) => {
    expect(fileError(bytes, signedProfile())).toBe("EMPTY_FILE");
  });

  it.each<[string, string]>([
    ["a quoted field not closed before the end", '2026-03-01,10,COP,"R-1,x,'],
    ["a quote inside an unquoted field", '2026-03-01,10,COP,R"1,x,'],
    ["text after a closing quote", '2026-03-01,10,COP,"R-1"x,y,'],
  ])("rejects %s with CSV_MALFORMED", (_label, line) => {
    expect(fileError(csv(BANK_HEADER, line), signedProfile())).toBe("CSV_MALFORMED");
  });

  it("keeps delimiters, line breaks and escaped quotes inside quoted fields", () => {
    const result = imported(
      utf8(`${BANK_HEADER}\r\n2026-03-01,"1500.00",COP,"Ref ""A"", 1","Line one\r\nline two",\r\n2026-03-02,5,COP,R-2,Next row,\r\n`),
      signedProfile(),
    );
    expect(result.movements.map((m) => [m.sourceRowNumber, m.signedAmount.minorUnits, m.originalReference, m.normalizedReference, m.description])).toEqual([
      [2, 150000n, 'Ref "A", 1', "REFA1", "Line one\r\nline two"],
      [3, 500n, "R-2", "R2", "Next row"],
    ]);
  });

  it("parses a tab-delimited file", () => {
    const result = imported(csv(BANK_HEADER.replaceAll(",", "\t"), "2026-03-01\t1,234.56\tUSD\tT-1\tTab row\t"), signedProfile({ format: format({ delimiter: "\t", thousands: "," }) }));
    expect(amountsOf(result)).toEqual([[2, 123456n, "USD", 2, "Inflow", "1,234.56"]]);
  });

  it.each<[string, string]>([
    ["an empty header name", "date,,amount,currency,reference,description"],
    ["header names equal after trim and case-fold", "date,amount,currency,reference,description, DATE "],
  ])("rejects %s with HEADER_INVALID", (_label, header) => {
    expect(fileError(csv(header, "2026-03-01,1,10,COP,R,x"), signedProfile())).toBe("HEADER_INVALID");
  });

  it.each<[string, number[]]>([
    ["a lone 0xFF byte", [0x64, 0xff, 0x0a]],
    ["a truncated two-byte sequence", [0x64, 0x61, 0xc3]],
    ["an overlong encoding", [0x64, 0xc0, 0xaf]],
    ["a lone continuation byte", [0x80, 0x64]],
  ])("rejects %s with INVALID_ENCODING", (_label, bytes) => {
    expect(fileError(new Uint8Array(bytes), signedProfile())).toBe("INVALID_ENCODING");
  });
});

describe("boundary: file size and row count limits", () => {
  const head = utf8(`${BANK_HEADER}\n2026-03-01,10,COP,SIZE-1,Size row,\n`);

  it("accepts exactly 2 MB and rejects one more byte with FILE_TOO_LARGE", () => {
    const exact = new Uint8Array(MAX_FILE_BYTES).fill(0x0a);
    exact.set(head);
    const result = imported(exact, signedProfile());
    expect([result.totalRows, result.acceptedRows]).toEqual([1, 1]);

    const over = new Uint8Array(MAX_FILE_BYTES + 1).fill(0x0a);
    over.set(head);
    expect(fileError(over, signedProfile())).toBe("FILE_TOO_LARGE");
  });

  it("accepts 5,000 data rows and rejects 5,001 with TOO_MANY_ROWS", () => {
    const rows = (count: number): string[] => Array.from({ length: count }, (_, index) => `2026-03-01,10,COP,ROW-${String(index)},Row,`);
    const result = imported(csv(BANK_HEADER, ...rows(MAX_DATA_ROWS)), signedProfile());
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([MAX_DATA_ROWS, MAX_DATA_ROWS, 0]);
    expect(fileError(csv(BANK_HEADER, ...rows(MAX_DATA_ROWS + 1)), signedProfile())).toBe("TOO_MANY_ROWS");
  });
});

// ------------------------------------------------------------------ coverage of Requirement 5 codes

describe("boundary: Requirement 5 code coverage", () => {
  it("reached every Row_Error code and every whole-import code through importCsv", () => {
    expect([...ROW_ERROR_CODES].filter((code) => !seenRowCodes.has(code))).toEqual([]);
    const fileCodes: FileErrorCode[] = [
      "FILE_TOO_LARGE",
      "TOO_MANY_ROWS",
      "INVALID_ENCODING",
      "EMPTY_FILE",
      "CSV_MALFORMED",
      "HEADER_INVALID",
      "MAPPING_INCOMPLETE",
      "FORMAT_PROFILE_INVALID",
      "IMPORT_PROFILE_INVALID",
    ];
    expect(fileCodes.filter((code) => !seenFileCodes.has(code))).toEqual([]);
  });
});
