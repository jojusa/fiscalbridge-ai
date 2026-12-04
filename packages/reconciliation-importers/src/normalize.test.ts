import { encodeContract, MovementIdSchema, MovementSchema, validate, type ImportProfile, type Movement, type RowError } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv/parse.js";
import { normalizeMovement, normalizeReference, normalizeRows, toMovementId, type NormalizeContext, type NormalizedRows } from "./normalize.js";
import { defaultBankProfile, defaultLedgerProfile, profileFingerprint } from "./profile.js";

const FILE_HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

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
    ...defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description" }),
    ...overrides,
  };
}

function absoluteProfile(overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    ...defaultBankProfile({ date: "date", amount: "amount", movementType: "type", reference: "reference" }),
    layout: "Absolute_With_Type",
    sign: { inflowTypeValues: ["IN", "Credit"], outflowTypeValues: ["OUT"] },
    ...overrides,
  };
}

function run(text: string, profile: ImportProfile, context: Partial<NormalizeContext> = {}): NormalizedRows {
  const parsed = parseCsv(text, profile.format.delimiter);
  if (!parsed.ok) throw new Error(`fixture does not parse: ${parsed.error}`);
  const result = normalizeRows(parsed.value, profile, { fileContentHash: FILE_HASH, ...context });
  if (!result.ok) throw new Error(`normalizeRows failed: ${result.error}`);
  expect(result.value.movements.length + result.value.rejectedRows).toBe(parsed.value.rows.length);
  return result.value;
}

/** Encodes to the JSON form and validates that again, as the HTTP and persistence boundaries do. */
function isValidMovement(movement: Movement): boolean {
  const encoded = encodeContract(MovementSchema, movement);
  return encoded.ok && validate(MovementSchema, encoded.value).ok;
}

const codes = (errors: readonly RowError[]) => errors.map((e) => [e.rowNumber, e.column ?? null, e.code]);

const SIGNED_HEADER = "date,amount,currency,reference,description,external_id";
const DC_HEADER = "date,debit,credit,reference,description";
const ABS_HEADER = "date,amount,type,reference";

describe("normalizeReference", () => {
  it("applies NFKD, strips marks, upper-cases and keeps only A-Z and 0-9", () => {
    expect(normalizeReference("Ref-Ñandú 001")).toBe("REFNANDU001");
    expect(normalizeReference("  inv/2026.ß ")).toBe("INV2026SS");
    expect(normalizeReference("ｆａｃｔ①")).toBe("FACT1");
    expect(normalizeReference("---")).toBe("");
  });

  it("is idempotent", () => {
    for (const text of ["Ref-Ñandú 001", "ǰeﬁ", "@SUM(A1)", ""]) {
      const once = normalizeReference(text);
      expect(normalizeReference(once)).toBe(once);
    }
  });
});

describe("Signed_Column", () => {
  it("keeps the parsed sign, assigns Direction, scope, currency Scale and literal originals", () => {
    const result = run(`${SIGNED_HEADER}\n2026-03-01,1500.25,COP,Ref-001,Payment A,TX-1\n2026-03-02,-20,USD,,Fee,\n`, signedProfile());
    expect(result.rowErrors).toEqual([]);
    const [inflow, outflow] = result.movements;
    expect(inflow).toMatchObject({
      accountScopeId: "DEMO-ACC-001",
      date: "2026-03-01",
      signedAmount: { minorUnits: 150025n, currency: "COP", scale: 2 },
      direction: "Inflow",
      originalAmountText: "1500.25",
      originalReference: "Ref-001",
      normalizedReference: "REF001",
      description: "Payment A",
      externalId: "TX-1",
      sourceRowNumber: 2,
      originalValues: { date: "2026-03-01", amount: "1500.25", currency: "COP", reference: "Ref-001", description: "Payment A", external_id: "TX-1" },
    });
    expect(inflow?.reviewFlags).toBeUndefined();
    expect(outflow).toMatchObject({ signedAmount: { minorUnits: -2000n, currency: "USD", scale: 2 }, direction: "Outflow", normalizedReference: "" });
    expect(outflow?.externalId).toBeUndefined();
    for (const movement of result.movements) expect(isValidMovement(movement)).toBe(true);
  });

  it("negates the value when Invert_Sign is true", () => {
    const profile = signedProfile({ sign: { invertSign: true } });
    const result = run(`${SIGNED_HEADER}\n2026-03-01,10,COP,R1,,\n2026-03-01,-10,COP,R2,,\n`, profile);
    expect(result.movements.map((m) => [m.signedAmount.minorUnits, m.direction])).toEqual([
      [-1000n, "Outflow"],
      [1000n, "Inflow"],
    ]);
  });

  it("uses the Account_Scope_ID of the import context", () => {
    const result = run(`${SIGNED_HEADER}\n2026-03-01,10,COP,R1,,\n`, signedProfile(), { accountScopeId: "DEMO-ACC-777" });
    expect(result.movements[0]?.accountScopeId).toBe("DEMO-ACC-777");
    expect(result.profileFingerprint).toBe(profileFingerprint(signedProfile(), "DEMO-ACC-777"));
  });

  it("reads the Scale from the Currency_Table and preserves amounts above 2^53", () => {
    const result = run(
      `${SIGNED_HEADER}\n2026-03-01,999999999999999.99,COP,R1,,\n2026-03-01,1234,JPY,R2,,\n2026-03-01,1.234,KWD,R3,,\n2026-03-01,7,usd,R4,,\n`,
      signedProfile(),
    );
    expect(result.rowErrors).toEqual([]);
    expect(result.movements.map((m) => m.signedAmount)).toEqual([
      { minorUnits: 99999999999999999n, currency: "COP", scale: 2 },
      { minorUnits: 1234n, currency: "JPY", scale: 0 },
      { minorUnits: 1234n, currency: "KWD", scale: 3 },
      { minorUnits: 700n, currency: "USD", scale: 2 },
    ]);
    expect(result.movements[0]?.signedAmount.minorUnits).toBeGreaterThan(2n ** 53n);
  });

  it("uses the profile default currency when the currency cell is blank or unmapped", () => {
    const profile = { ...defaultBankProfile({ date: "date", amount: "amount", reference: "reference" }), defaultCurrency: "EUR" };
    const result = run("date,amount,reference\n2026-03-01,5,R1\n", profile);
    expect(result.movements[0]?.signedAmount).toEqual({ minorUnits: 500n, currency: "EUR", scale: 2 });
    const blank = run(`${SIGNED_HEADER}\n2026-03-01,5, ,R1,,\n`, signedProfile({ defaultCurrency: "USD" }));
    expect(blank.movements[0]?.signedAmount.currency).toBe("USD");
  });

  it("ignores mapped columns the layout does not read", () => {
    const base = signedProfile();
    const withDebit = { ...base, mapping: { ...base.mapping, debit: "description" } };
    const text = `${SIGNED_HEADER}\n2026-03-01,5,COP,R1,not an amount,\n`;
    expect(run(text, withDebit)).toEqual(run(text, base));
  });
});

describe("Debit_Credit_Columns", () => {
  it("uses the filled column: positive for the Inflow column, negative otherwise", () => {
    const text = `${DC_HEADER}\n2026-03-01,100,,R1,\n2026-03-01,,50.5,R2,\n`;
    const debitInflow = run(text, debitCreditProfile());
    expect(debitInflow.movements.map((m) => [m.signedAmount.minorUnits, m.direction, m.originalAmountText])).toEqual([
      [10000n, "Inflow", "100"],
      [-5050n, "Outflow", "50.5"],
    ]);
    const creditInflow = run(text, debitCreditProfile({ sign: { inflowColumn: "credit" } }));
    expect(creditInflow.movements.map((m) => [m.signedAmount.minorUnits, m.direction])).toEqual([
      [-10000n, "Outflow"],
      [5050n, "Inflow"],
    ]);
  });

  it("treats a zero cell as unfilled (Requirement 5.16)", () => {
    const result = run(`${DC_HEADER}\n2026-03-01,0,25,R1,\n2026-03-01,0.00,,R2,\n`, debitCreditProfile());
    expect(result.movements).toHaveLength(1);
    expect(result.movements[0]).toMatchObject({ signedAmount: { minorUnits: -2500n }, direction: "Outflow", originalAmountText: "25" });
    expect(codes(result.rowErrors)).toEqual([[3, "debit", "AMOUNT_ZERO"]]);
  });

  it("reports both-filled and both-empty on each of the two columns", () => {
    const result = run(`${DC_HEADER}\n2026-03-01,10,20,R1,\n2026-03-01,,,R2,\n2026-03-01,-10,20,R3,\n`, debitCreditProfile());
    expect(codes(result.rowErrors)).toEqual([
      [2, "debit", "DEBIT_CREDIT_BOTH_FILLED"],
      [2, "credit", "DEBIT_CREDIT_BOTH_FILLED"],
      [3, "debit", "DEBIT_CREDIT_BOTH_EMPTY"],
      [3, "credit", "DEBIT_CREDIT_BOTH_EMPTY"],
      [4, "debit", "DEBIT_CREDIT_BOTH_FILLED"],
      [4, "credit", "DEBIT_CREDIT_BOTH_FILLED"],
    ]);
  });

  it("rejects a negative value in a debit or credit column", () => {
    const result = run(`${DC_HEADER}\n2026-03-01,-10,,R1,\n2026-03-01,,-0.5,R2,\n`, debitCreditProfile());
    expect(codes(result.rowErrors)).toEqual([
      [2, "debit", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
      [3, "credit", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
    ]);
  });

  it("reports per-cell parse errors before pair conditions", () => {
    const result = run(`${DC_HEADER}\n2026-03-01,1.2.3,7,R1,\n2026-03-01,abc,x,R2,\n`, debitCreditProfile());
    expect(codes(result.rowErrors)).toEqual([
      [2, "debit", "AMOUNT_FORMAT_INVALID"],
      [3, "debit", "AMOUNT_FORMAT_INVALID"],
      [3, "credit", "AMOUNT_FORMAT_INVALID"],
    ]);
  });
});

describe("Absolute_With_Type", () => {
  it("signs the absolute amount by the trimmed, case-folded type value", () => {
    const result = run(`${ABS_HEADER}\n2026-03-01,10,in,R1\n2026-03-01,10, CREDIT ,R2\n2026-03-01,4,Out,R3\n`, absoluteProfile());
    expect(result.movements.map((m) => [m.signedAmount.minorUnits, m.direction])).toEqual([
      [1000n, "Inflow"],
      [1000n, "Inflow"],
      [-400n, "Outflow"],
    ]);
  });

  it("reports missing, unknown and negative values", () => {
    const result = run(`${ABS_HEADER}\n2026-03-01,10,TRANSFER,R1\n2026-03-01,-10,IN,R2\n2026-03-01,,,R3\n`, absoluteProfile());
    expect(codes(result.rowErrors)).toEqual([
      [2, "type", "UNKNOWN_MOVEMENT_TYPE"],
      [3, "amount", "NEGATIVE_IN_ABSOLUTE_COLUMN"],
      [4, "amount", "REQUIRED_VALUE_MISSING"],
      [4, "type", "REQUIRED_VALUE_MISSING"],
    ]);
  });
});

describe("Row_Error codes and precedence", () => {
  it("records every Requirement 5.7 code for Signed_Column rows", () => {
    const rows = [
      "2026-03-01,10,COP,R1", // 2: COLUMN_COUNT_MISMATCH
      ",10,COP,R2,,", // 3: REQUIRED_VALUE_MISSING (date)
      "2026-02-30,10,COP,R3,,", // 4: DATE_INVALID
      "2026-03-01,$10,COP,R4,,", // 5: AMOUNT_FORMAT_INVALID
      "2026-03-01,1234567890123456,COP,R5,,", // 6: AMOUNT_OUT_OF_RANGE
      "2026-03-01,1.5,JPY,R6,,", // 7: PRECISION_EXCEEDS_SCALE
      "2026-03-01,0.00,COP,R7,,", // 8: AMOUNT_ZERO
      "2026-03-01,10,XXX,R8,,", // 9: CURRENCY_UNSUPPORTED
      "2026-03-01,10,COP,,,", // 10: REQUIRED_VALUE_MISSING (reference and description)
      "2026-03-01,,COP,R9,,", // 11: REQUIRED_VALUE_MISSING (amount)
    ];
    const result = run(`${SIGNED_HEADER}\n${rows.join("\n")}\n`, signedProfile());
    expect(result.movements).toEqual([]);
    expect(codes(result.rowErrors)).toEqual([
      [2, null, "COLUMN_COUNT_MISMATCH"],
      [3, "date", "REQUIRED_VALUE_MISSING"],
      [4, "date", "DATE_INVALID"],
      [5, "amount", "AMOUNT_FORMAT_INVALID"],
      [6, "amount", "AMOUNT_OUT_OF_RANGE"],
      [7, "amount", "PRECISION_EXCEEDS_SCALE"],
      [8, "amount", "AMOUNT_ZERO"],
      [9, "currency", "CURRENCY_UNSUPPORTED"],
      [10, "reference", "REQUIRED_VALUE_MISSING"],
      [10, "description", "REQUIRED_VALUE_MISSING"],
      [11, "amount", "REQUIRED_VALUE_MISSING"],
    ]);
    expect(result.rowErrors[3]).toMatchObject({ originalValue: "$10" });
    expect(result.rowErrors[0]?.originalValue).toBeUndefined();
  });

  it("records only COLUMN_COUNT_MISMATCH for a wrong field count", () => {
    const result = run(`${SIGNED_HEADER}\n2026-02-30,abc,XXX,,,,extra\n`, signedProfile());
    expect(codes(result.rowErrors)).toEqual([[2, null, "COLUMN_COUNT_MISMATCH"]]);
  });

  it("records the first applicable condition per affected column, in column order", () => {
    // Bad date, bad amount and unsupported currency: three columns, one error each.
    // A 41-character text that also breaks the grammar is AMOUNT_FORMAT_INVALID (earlier in the table).
    const longInvalid = `${"9".repeat(40)}x`;
    const text = `${SIGNED_HEADER}\n2026-13-01,${longInvalid},XXX,R1,,\n2026-03-01,${"1".repeat(41)},COP,R2,,\n`;
    const first = run(text, signedProfile());
    expect(codes(first.rowErrors)).toEqual([
      [2, "date", "DATE_INVALID"],
      [2, "amount", "AMOUNT_FORMAT_INVALID"],
      [2, "currency", "CURRENCY_UNSUPPORTED"],
      [3, "amount", "AMOUNT_OUT_OF_RANGE"],
    ]);
    expect(run(text, signedProfile())).toEqual(first);
  });

  it("does not judge precision when the currency is unsupported", () => {
    const result = run(`${SIGNED_HEADER}\n2026-03-01,1.123456,XXX,R1,,\n`, signedProfile());
    expect(codes(result.rowErrors)).toEqual([[2, "currency", "CURRENCY_UNSUPPORTED"]]);
  });

  it("reports an unsupported default currency without a column", () => {
    const profile = { ...defaultBankProfile({ date: "date", amount: "amount", reference: "reference" }), defaultCurrency: "XXX" };
    const result = run("date,amount,reference\n2026-03-01,5,R1\n", profile);
    expect(result.rowErrors).toEqual([
      { rowNumber: 2, code: "CURRENCY_UNSUPPORTED", message: expect.any(String) as string, originalValue: "XXX" },
    ]);
  });
});

describe("zero-amount policy (financial invariant 6)", () => {
  const text = `${SIGNED_HEADER}\n2026-03-01,0,COP,R1,,\n2026-03-01,-0.00,COP,R2,,\n`;

  it("reject (default) records AMOUNT_ZERO and keeps the row traceable", () => {
    const result = run(text, signedProfile());
    expect(result.movements).toEqual([]);
    expect(codes(result.rowErrors)).toEqual([
      [2, "amount", "AMOUNT_ZERO"],
      [3, "amount", "AMOUNT_ZERO"],
    ]);
    expect(result.rejectedRows).toBe(2);
  });

  it("accept-for-review keeps flagged zero movements", () => {
    const result = run(text, signedProfile({ zeroAmountPolicy: "accept-for-review" }));
    expect(result.rowErrors).toEqual([]);
    expect(result.movements.map((m) => [m.signedAmount.minorUnits, m.direction, m.reviewFlags, m.originalAmountText])).toEqual([
      [0n, "Inflow", ["AMOUNT_ZERO"], "0"],
      [0n, "Outflow", ["AMOUNT_ZERO"], "-0.00"],
    ]);
    for (const movement of result.movements) expect(isValidMovement(movement)).toBe(true);
  });

  it("accept-for-review applies to zero debit/credit cells and absolute amounts", () => {
    const dc = run(`${DC_HEADER}\n2026-03-01,,0,R1,\n2026-03-01,,,R2,\n`, debitCreditProfile({ zeroAmountPolicy: "accept-for-review" }));
    expect(dc.movements.map((m) => [m.signedAmount.minorUnits, m.direction, m.reviewFlags])).toEqual([[0n, "Outflow", ["AMOUNT_ZERO"]]]);
    expect(codes(dc.rowErrors)).toEqual([
      [3, "debit", "DEBIT_CREDIT_BOTH_EMPTY"],
      [3, "credit", "DEBIT_CREDIT_BOTH_EMPTY"],
    ]);
    const abs = run(`${ABS_HEADER}\n2026-03-01,0,OUT,R1\n`, absoluteProfile({ zeroAmountPolicy: "accept-for-review" }));
    expect(abs.movements.map((m) => [m.signedAmount.minorUnits, m.direction, m.reviewFlags])).toEqual([[0n, "Outflow", ["AMOUNT_ZERO"]]]);
  });
});

describe("DUPLICATE_EXTERNAL_ID", () => {
  it("rejects every row sharing a non-blank External_ID and keeps look-alike rows without one", () => {
    const text = [
      SIGNED_HEADER,
      "2026-03-01,10,COP,R1,,TX-1",
      "2026-03-01,10,COP,R1,, TX-1 ",
      "2026-02-30,10,COP,R1,,TX-1",
      "2026-03-01,10,COP,R1,,TX-2",
      "2026-03-01,10,COP,R1,,",
      "2026-03-01,10,COP,R1,,",
    ].join("\n");
    const result = run(text, signedProfile());
    expect(codes(result.rowErrors)).toEqual([
      [2, "external_id", "DUPLICATE_EXTERNAL_ID"],
      [3, "external_id", "DUPLICATE_EXTERNAL_ID"],
      [4, "date", "DATE_INVALID"],
      [4, "external_id", "DUPLICATE_EXTERNAL_ID"],
    ]);
    expect(result.movements.map((m) => [m.sourceRowNumber, m.externalId ?? null])).toEqual([
      [5, "TX-2"],
      [6, null],
      [7, null],
    ]);
    expect(new Set(result.movements.map((m) => m.movementId)).size).toBe(3);
  });
});

describe("Original_Values are literal (Requirement 5.9)", () => {
  it("stores formula-like cells unevaluated and keyed by the header exactly as read", () => {
    const profile = { ...defaultBankProfile({ date: "Fecha", amount: "Monto", reference: "Ref", description: "Desc", externalId: "Id" }) };
    const text = 'Fecha,Monto,Ref,Desc,Id,Extra\n2026-03-01,-5,@SUM(A1),"=1+2",+57,-cmd\n';
    const [movement] = run(text, profile).movements;
    expect(movement).toMatchObject({
      originalValues: { Fecha: "2026-03-01", Monto: "-5", Ref: "@SUM(A1)", Desc: "=1+2", Id: "+57", Extra: "-cmd" },
      originalReference: "@SUM(A1)",
      normalizedReference: "SUMA1",
      description: "=1+2",
      externalId: "+57",
      originalAmountText: "-5",
    });
  });
});

describe("Movement_ID (design §3.11)", () => {
  const fingerprint = profileFingerprint(signedProfile());

  it("is stable and matches the identifier grammar", () => {
    const id = toMovementId("bank", FILE_HASH, fingerprint, 2);
    expect(toMovementId("bank", FILE_HASH, fingerprint, 2)).toBe(id);
    expect(id).toMatch(/^BANK-[0-9a-f]{64}$/);
    expect(validate(MovementIdSchema, id).ok).toBe(true);
    expect(toMovementId("ledger", FILE_HASH, fingerprint, 2)).toMatch(/^LEDGER-[0-9a-f]{64}$/);
  });

  it("changes with source, file hash, profile fingerprint and row number", () => {
    const ids = new Set([
      toMovementId("bank", FILE_HASH, fingerprint, 2),
      toMovementId("ledger", FILE_HASH, fingerprint, 2),
      toMovementId("bank", OTHER_HASH, fingerprint, 2),
      toMovementId("bank", FILE_HASH, profileFingerprint(signedProfile({ sign: { invertSign: true } })), 2),
      toMovementId("bank", FILE_HASH, fingerprint, 3),
    ]);
    expect(ids.size).toBe(5);
  });

  it("normalizeRows derives IDs from the file hash, the profile fingerprint and the row number", () => {
    const text = `${SIGNED_HEADER}\n2026-03-01,10,COP,R1,,\n\n2026-03-01,10,COP,R1,,\n`;
    const first = run(text, signedProfile());
    expect(first.movements.map((m) => m.movementId)).toEqual([
      toMovementId("bank", FILE_HASH, fingerprint, 2),
      toMovementId("bank", FILE_HASH, fingerprint, 4),
    ]);
    expect(run(text, signedProfile())).toEqual(first);
    const other = run(text, signedProfile(), { fileContentHash: OTHER_HASH });
    expect(other.movements[0]?.movementId).not.toBe(first.movements[0]?.movementId);
  });
});

describe("normalizeMovement", () => {
  it("returns a deep-equal movement for normalized input (idempotence)", () => {
    const result = run(
      `${SIGNED_HEADER}\n2026-03-01,10,COP,Ref-Ñ 1,d,TX\n2026-03-01,0,COP,R2,,\n`,
      signedProfile({ zeroAmountPolicy: "accept-for-review" }),
    );
    for (const movement of result.movements) {
      const again = normalizeMovement(movement);
      expect(again).toEqual(movement);
      expect(normalizeMovement(again)).toEqual(movement);
    }
  });
});

describe("profile checks", () => {
  it("returns the profile-level code when a mapped column is not in the header", () => {
    const parsed = parseCsv("date,amount\n2026-03-01,1\n", ",");
    if (!parsed.ok) throw new Error("fixture");
    const result = normalizeRows(parsed.value, signedProfile(), { fileContentHash: FILE_HASH });
    expect(result).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
  });

  it("returns IMPORT_PROFILE_INVALID for unusable Absolute_With_Type lists", () => {
    const parsed = parseCsv(`${ABS_HEADER}\n2026-03-01,1,IN,R\n`, ",");
    if (!parsed.ok) throw new Error("fixture");
    const result = normalizeRows(parsed.value, absoluteProfile({ sign: { inflowTypeValues: ["IN"], outflowTypeValues: ["in"] } }), {
      fileContentHash: FILE_HASH,
    });
    expect(result).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
  });
});
