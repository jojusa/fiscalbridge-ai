import {
  createCurrencyTable,
  encodeContract,
  ImportResultSchema,
  sha256Hex,
  validate,
  type ImportProfile,
  type ImportResult,
} from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES } from "./csv/decode.js";
import { MAX_DATA_ROWS } from "./csv/parse.js";
import { duplicateRowWarnings, importCsv, type FileErrorCode } from "./import.js";
import { toMovementId } from "./normalize.js";
import { defaultBankProfile, defaultLedgerProfile, profileFingerprint } from "./profile.js";

const SCOPE = "DEMO-ACC-001";
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function bankProfile(overrides: Partial<ImportProfile> = {}): ImportProfile {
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

function ledgerProfile(overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    ...defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description" }),
    ...overrides,
  };
}

function imported(bytes: Uint8Array, profile: ImportProfile, scope = SCOPE): ImportResult {
  const result = importCsv(bytes, profile, scope);
  if (!result.ok) throw new Error(`importCsv failed: ${result.error}`);
  expect(result.value.totalRows).toBe(result.value.acceptedRows + result.value.rejectedRows);
  expect(result.value.acceptedRows).toBe(result.value.movements.length);
  return result.value;
}

function failure(bytes: Uint8Array, profile: unknown, scope = SCOPE): FileErrorCode | undefined {
  const result = importCsv(bytes, profile as ImportProfile, scope);
  return result.ok ? undefined : result.error;
}

const BANK_HEADER = "date,amount,currency,reference,description,external_id";
const LEDGER_HEADER = "date,debit,credit,reference,description";

describe("importCsv: bank file, Signed_Column", () => {
  const text = [
    BANK_HEADER,
    "2026-03-01,1500.25,COP,Ref-001,Payment A,TX-1",
    "2026-03-02,-20,USD,,Bank fee,",
    "2026-03-03,90071992547409.93,COP,BIG-1,Large transfer,TX-3",
  ].join("\n");
  const bytes = utf8(text);

  it("returns accepted movements, counts, scope and the raw-bytes hash", () => {
    const profile = bankProfile();
    const result = imported(bytes, profile);
    expect(result.contractVersion).toBe(1);
    expect(result.fileContentHash).toBe(sha256Hex(bytes));
    expect(result.accountScopeId).toBe(SCOPE);
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([3, 3, 0]);
    expect(result.rowErrors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.movements.map((m) => [m.sourceRowNumber, m.signedAmount.minorUnits, m.signedAmount.currency, m.direction])).toEqual([
      [2, 150025n, "COP", "Inflow"],
      [3, -2000n, "USD", "Outflow"],
      [4, 9007199254740993n, "COP", "Inflow"],
    ]);
    expect(result.movements.every((m) => m.accountScopeId === SCOPE)).toBe(true);
    expect(result.movements[2]?.originalAmountText).toBe("90071992547409.93");
    const fingerprint = profileFingerprint(profile, SCOPE);
    expect(result.movements.map((m) => m.movementId)).toEqual(
      [2, 3, 4].map((row) => toMovementId("bank", sha256Hex(bytes), fingerprint, row)),
    );
  });

  it("is deterministic for the same bytes, profile and scope", () => {
    expect(imported(bytes, bankProfile())).toEqual(imported(bytes, bankProfile()));
  });

  it("assigns the import's Account_Scope_ID, which changes the Movement_IDs", () => {
    const other = imported(bytes, bankProfile(), "DEMO-ACC-002");
    expect(other.movements.every((m) => m.accountScopeId === "DEMO-ACC-002")).toBe(true);
    expect(other.movements[0]?.movementId).not.toBe(imported(bytes, bankProfile()).movements[0]?.movementId);
  });
});

describe("importCsv: ledger file, Debit_Credit_Columns", () => {
  it("makes debit Inflow and credit Outflow with the default ledger profile", () => {
    const text = [LEDGER_HEADER, "2026-03-01,1500.25,,Ref-001,Customer receipt", "2026-03-02,,20.00,FEE-1,Bank fee"].join("\r\n");
    const result = imported(utf8(text), ledgerProfile());
    expect(result.profile.layout).toBe("Debit_Credit_Columns");
    expect(result.movements.map((m) => [m.signedAmount.minorUnits, m.direction, m.originalAmountText])).toEqual([
      [150025n, "Inflow", "1500.25"],
      [-2000n, "Outflow", "20.00"],
    ]);
    expect(result.movements[0]?.movementId.startsWith("LEDGER-")).toBe(true);
  });
});

describe("importCsv: byte order mark", () => {
  it("strips a leading BOM for parsing but hashes the raw bytes", () => {
    const plain = utf8(`${BANK_HEADER}\n2026-03-01,10,COP,R1,Payment,`);
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...plain]);
    const a = imported(plain, bankProfile());
    const b = imported(withBom, bankProfile());
    expect(b.fileContentHash).toBe(sha256Hex(withBom));
    expect(b.fileContentHash).not.toBe(a.fileContentHash);
    expect(Object.keys(b.movements[0]?.originalValues ?? {})).toEqual(BANK_HEADER.split(","));
    expect(b.movements[0]?.signedAmount).toEqual(a.movements[0]?.signedAmount);
  });
});

describe("importCsv: DUPLICATE_ROW warnings", () => {
  it("warns once per group, keeps every row and lists row numbers", () => {
    const text = [
      BANK_HEADER,
      "2026-03-01,100,COP,INV-1,Payment,", // row 2
      "2026-03-01,100,COP,INV-2,Payment,", // row 3: other reference
      "2026-03-01,100,COP,inv 1,Other text,", // row 4: same normalized reference as row 2
      "2026-03-05,-7,COP,,Monthly fee,", // row 5: empty reference, description decides
      "2026-03-05,-7,COP,---,Monthly fee,", // row 6: reference normalizes to empty
      "2026-03-05,-7,USD,,Monthly fee,", // row 7: other currency
    ].join("\n");
    const result = imported(utf8(text), bankProfile());
    expect(result.acceptedRows).toBe(6);
    expect(result.warnings.map((w) => [w.code, w.rowNumbers])).toEqual([
      ["DUPLICATE_ROW", [2, 4]],
      ["DUPLICATE_ROW", [5, 6]],
    ]);
    expect(new Set(result.movements.map((m) => m.movementId)).size).toBe(6);
  });

  it("does not group a reference with an equal description", () => {
    const text = [BANK_HEADER, "2026-03-01,100,COP,ABC,x,", "2026-03-01,100,COP,,ABC,"].join("\n");
    expect(imported(utf8(text), bankProfile()).warnings).toEqual([]);
  });

  it("ignores rejected rows", () => {
    const text = [BANK_HEADER, "2026-03-01,100,COP,R,x,", "2026-02-30,100,COP,R,x,"].join("\n");
    const result = imported(utf8(text), bankProfile());
    expect(result.warnings).toEqual([]);
    expect(result.rowErrors.map((e) => e.code)).toEqual(["DATE_INVALID"]);
  });

  it("returns no warnings for no movements", () => {
    expect(duplicateRowWarnings([])).toEqual([]);
  });
});

describe("importCsv: counts", () => {
  it("counts every non-blank data row as accepted or rejected and skips blank records", () => {
    const text = [
      BANK_HEADER,
      "2026-03-01,10,COP,R1,ok,", // row 2 accepted
      "", // row 3 blank, not a data row
      "2026-03-01,abc,COP,R2,bad amount,", // row 4 rejected
      "2026-03-01,10,COP", // row 5 wrong field count
      ",,,,,", // row 6 all-empty, still a data row
      "   ", // row 7 blank
      "2026-03-02,5,EUR,R3,ok,", // row 8 accepted
    ].join("\n");
    const result = imported(utf8(text), bankProfile());
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([5, 2, 3]);
    expect([...new Set(result.rowErrors.map((e) => e.rowNumber))]).toEqual([4, 5, 6]);
    expect(result.rowErrors.find((e) => e.rowNumber === 5)?.code).toBe("COLUMN_COUNT_MISMATCH");
  });
});

describe("importCsv: zero amounts", () => {
  const text = [BANK_HEADER, "2026-03-01,0.00,COP,Z1,zero,", "2026-03-01,10,COP,R1,ok,"].join("\n");

  it("rejects a zero amount with AMOUNT_ZERO by default and keeps it traceable", () => {
    const result = imported(utf8(text), bankProfile());
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([2, 1, 1]);
    expect(result.rowErrors).toMatchObject([{ rowNumber: 2, column: "amount", code: "AMOUNT_ZERO", originalValue: "0.00" }]);
  });

  it("keeps a zero amount as a flagged movement under accept-for-review", () => {
    const result = imported(utf8(text), bankProfile({ zeroAmountPolicy: "accept-for-review" }));
    expect([result.totalRows, result.acceptedRows, result.rejectedRows]).toEqual([2, 2, 0]);
    expect(result.movements[0]).toMatchObject({ sourceRowNumber: 2, reviewFlags: ["AMOUNT_ZERO"] });
    expect(result.movements[0]?.signedAmount.minorUnits).toBe(0n);
    expect(result.movements[1]?.reviewFlags).toBeUndefined();
  });
});

describe("importCsv: options", () => {
  it("uses the given Currency_Table", () => {
    const table = createCurrencyTable({ USD: 2 });
    if (!table.ok) throw new Error("table");
    const result = importCsv(utf8(`${BANK_HEADER}\n2026-03-01,10,COP,R1,x,\n2026-03-01,10,USD,R2,x,`), bankProfile(), SCOPE, {
      currencyTable: table.value,
    });
    expect(result.ok && result.value.rowErrors.map((e) => [e.rowNumber, e.code])).toEqual([[2, "CURRENCY_UNSUPPORTED"]]);
  });
});

describe("importCsv: output validation", () => {
  it("returns a value that encodes, validates and round-trips deep-equal", () => {
    const text = [BANK_HEADER, "2026-03-01,90071992547409.93,COP,R1,=1+2,TX-1", "2026-03-01,90071992547409.93,COP,R1,@SUM,"].join("\n");
    const result = imported(utf8(text), bankProfile());
    expect(result.warnings).toHaveLength(1);
    const encoded = encodeContract(ImportResultSchema, result);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.value.movements[0]?.signedAmount.minorUnits).toBe("9007199254740993");
    const decoded = validate(ImportResultSchema, JSON.parse(JSON.stringify(encoded.value)));
    expect(decoded).toEqual({ ok: true, value: result });
    expect(result.movements[0]?.description).toBe("=1+2");
  });
});

describe("importCsv: whole-import errors", () => {
  const valid = utf8(`${BANK_HEADER}\n2026-03-01,10,COP,R1,x,`);

  it.each<[string, () => FileErrorCode | undefined, FileErrorCode]>([
    ["file above 2 MB", () => failure(new Uint8Array(MAX_FILE_BYTES + 1).fill(0x61), bankProfile()), "FILE_TOO_LARGE"],
    ["size checked before the profile", () => failure(new Uint8Array(MAX_FILE_BYTES + 1), null), "FILE_TOO_LARGE"],
    ["invalid UTF-8", () => failure(new Uint8Array([0x64, 0x61, 0xff, 0x0a]), bankProfile()), "INVALID_ENCODING"],
    ["empty file", () => failure(new Uint8Array(0), bankProfile()), "EMPTY_FILE"],
    ["header only", () => failure(utf8(`${BANK_HEADER}\n\n`), bankProfile()), "EMPTY_FILE"],
    ["unclosed quote", () => failure(utf8(`${BANK_HEADER}\n2026-03-01,10,COP,"R1,x,`), bankProfile()), "CSV_MALFORMED"],
    ["duplicate header", () => failure(utf8("date,amount,Date\n2026-03-01,10,x"), bankProfile()), "HEADER_INVALID"],
    [
      "too many rows",
      () => failure(utf8(`${BANK_HEADER}\n${"2026-03-01,10,COP,R,x,\n".repeat(MAX_DATA_ROWS + 1)}`), bankProfile()),
      "TOO_MANY_ROWS",
    ],
    ["mapped column missing from header", () => failure(utf8("date,value,reference\n2026-03-01,10,R"), bankProfile()), "MAPPING_INCOMPLETE"],
    [
      "mapping lacks the amount field",
      () => failure(valid, bankProfile({ mapping: { date: "date", reference: "reference" } })),
      "MAPPING_INCOMPLETE",
    ],
    [
      "decimal equals thousands separator",
      () => failure(valid, bankProfile({ format: { delimiter: ",", decimal: ",", thousands: ",", dateFormat: "YYYY-MM-DD" } })),
      "FORMAT_PROFILE_INVALID",
    ],
    [
      "Absolute_With_Type without type values",
      () => failure(valid, bankProfile({ layout: "Absolute_With_Type", sign: {}, mapping: { date: "date", amount: "amount", movementType: "type", reference: "reference" } })),
      "IMPORT_PROFILE_INVALID",
    ],
    ["profile is not an object", () => failure(valid, null), "IMPORT_PROFILE_INVALID"],
    ["unsupported contract version", () => failure(valid, { ...bankProfile(), contractVersion: 2 }), "UNSUPPORTED_CONTRACT_VERSION"],
    ["invalid Account_Scope_ID", () => failure(valid, bankProfile(), "../etc"), "ACCOUNT_SCOPE_ID_INVALID"],
  ])("%s", (_label, run, expected) => {
    expect(run()).toBe(expected);
  });

  it("never reaches IMPORT_INTERNAL_ERROR for adversarial byte inputs", () => {
    const inputs = [
      new Uint8Array([0x22]),
      new Uint8Array([0xef, 0xbb, 0xbf]),
      utf8('"\n'),
      utf8("__proto__,amount\n1,2"),
      utf8(`${BANK_HEADER}\n${"\r".repeat(1000)}`),
      utf8(`${BANK_HEADER}\n2026-03-01,${"9".repeat(40)},COP,R,x,`),
    ];
    for (const bytes of inputs) {
      const result = importCsv(bytes, bankProfile(), SCOPE);
      expect(result.ok ? "ok" : result.error).not.toBe("IMPORT_INTERNAL_ERROR");
    }
  });
});
