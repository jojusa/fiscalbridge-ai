import { ImportProfileSchema, validate, type ImportProfile } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_FIELDS,
  COLUMN_SYNONYMS,
  checkColumnMapping,
  checkImportProfile,
  checkSignConvention,
  columnIndex,
  defaultBankProfile,
  defaultLedgerProfile,
  profileFingerprint,
  proposeColumnMapping,
  proposeProfileAndMapping,
  synonymKey,
} from "./profile.js";

const BANK_HEADER = ["Fecha", "Referencia", "Descripción", "Monto", "Moneda", "ID Transacción"];
const LEDGER_HEADER = ["date", "reference", "description", "debit", "credit", "currency", "external_id"];

function absoluteProfile(inflow: string[], outflow: string[]): ImportProfile {
  return {
    ...defaultBankProfile({ date: "date", amount: "amount", movementType: "type", reference: "ref" }),
    layout: "Absolute_With_Type",
    sign: { inflowTypeValues: inflow, outflowTypeValues: outflow },
  };
}

describe("default profiles", () => {
  it("Default_Bank_Profile is Signed_Column, Invert_Sign false, credit inflow when switched, empty type lists", () => {
    const profile = defaultBankProfile();
    expect(profile).toMatchObject({
      source: "bank",
      layout: "Signed_Column",
      format: { delimiter: ",", decimal: ".", thousands: "", dateFormat: "YYYY-MM-DD" },
      sign: { invertSign: false, inflowColumn: "credit", inflowTypeValues: [], outflowTypeValues: [] },
      zeroAmountPolicy: "reject",
    });
    expect(profile.defaultAccountScopeId.startsWith("DEMO-")).toBe(true);
    expect(validate(ImportProfileSchema, profile).ok).toBe(true);
  });

  it("Default_Ledger_Profile is Debit_Credit_Columns with debit inflow and empty type lists", () => {
    const profile = defaultLedgerProfile();
    expect(profile).toMatchObject({
      source: "ledger",
      layout: "Debit_Credit_Columns",
      sign: { invertSign: false, inflowColumn: "debit", inflowTypeValues: [], outflowTypeValues: [] },
    });
    expect(validate(ImportProfileSchema, profile).ok).toBe(true);
  });

  it("returns a fresh object on every call", () => {
    const first = defaultBankProfile();
    first.format.delimiter = ";";
    expect(defaultBankProfile().format.delimiter).toBe(",");
  });
});

describe("synonym list", () => {
  it("is written in key form and disjoint across fields", () => {
    const owner = new Map<string, string>();
    for (const field of CANONICAL_FIELDS) {
      for (const synonym of COLUMN_SYNONYMS[field]) {
        expect(synonymKey(synonym)).toBe(synonym);
        expect(owner.get(synonym)).toBeUndefined();
        owner.set(synonym, field);
      }
    }
  });

  it("matches case-insensitively and ignores accents and separators", () => {
    expect(synonymKey("  FECHA ")).toBe("fecha");
    expect(synonymKey("Débito")).toBe("debito");
    expect(synonymKey("External_ID")).toBe("external id");
    expect(synonymKey("txn-id")).toBe("txn id");
  });
});

describe("proposeProfileAndMapping", () => {
  it("proposes the bank default and maps Spanish headers exactly as read", () => {
    const { profile, mapping } = proposeProfileAndMapping(BANK_HEADER, "bank");
    expect(mapping).toEqual({
      date: "Fecha",
      reference: "Referencia",
      description: "Descripción",
      amount: "Monto",
      currency: "Moneda",
      externalId: "ID Transacción",
    });
    expect(profile.layout).toBe("Signed_Column");
    expect(profile.mapping).toEqual(mapping);
    expect(checkImportProfile(profile, BANK_HEADER)).toEqual({ ok: true, value: profile });
  });

  it("proposes the ledger default with debit and credit columns", () => {
    const { profile, mapping } = proposeProfileAndMapping(LEDGER_HEADER, "ledger");
    expect(mapping).toEqual({
      date: "date",
      reference: "reference",
      description: "description",
      debit: "debit",
      credit: "credit",
      currency: "currency",
      externalId: "external_id",
    });
    expect(profile.layout).toBe("Debit_Credit_Columns");
    expect(checkImportProfile(profile, LEDGER_HEADER).ok).toBe(true);
  });

  it("chooses by synonym priority, then leftmost header", () => {
    expect(proposeColumnMapping(["Value Date", "Posting Date", "Transaction Date"]).date).toBe("Transaction Date");
    expect(proposeColumnMapping(["Date ", "date"]).date).toBe("Date ");
  });

  it("never maps one header to two fields and leaves unknown headers unmapped", () => {
    const mapping = proposeColumnMapping(["Date", "Amount", "Balance", "Notes", "Type"]);
    expect(mapping).toEqual({ date: "Date", amount: "Amount", movementType: "Type" });
    const values = Object.values(mapping);
    expect(new Set(values).size).toBe(values.length);
  });

  it("does not depend on header order for the chosen field set", () => {
    const forward = proposeColumnMapping(LEDGER_HEADER);
    const reversed = proposeColumnMapping([...LEDGER_HEADER].reverse());
    expect(reversed).toEqual(forward);
  });

  it("handles empty and over-long headers without throwing", () => {
    expect(proposeColumnMapping([])).toEqual({});
    expect(proposeColumnMapping(["", "   ", `${" ".repeat(300)}date`])).toEqual({});
  });
});

describe("checkColumnMapping (MAPPING_INCOMPLETE per layout)", () => {
  const base = { date: "date", reference: "ref" };

  it("requires date", () => {
    expect(checkColumnMapping({ amount: "amount", reference: "ref" }, "Signed_Column")).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
  });

  it("requires the layout amount columns", () => {
    expect(checkColumnMapping({ ...base, amount: "amount" }, "Signed_Column").ok).toBe(true);
    expect(checkColumnMapping(base, "Signed_Column")).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
    expect(checkColumnMapping({ ...base, debit: "debit", credit: "credit" }, "Debit_Credit_Columns").ok).toBe(true);
    expect(checkColumnMapping({ ...base, debit: "debit" }, "Debit_Credit_Columns")).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
    expect(checkColumnMapping({ ...base, amount: "amount", movementType: "type" }, "Absolute_With_Type").ok).toBe(true);
    expect(checkColumnMapping({ ...base, amount: "amount" }, "Absolute_With_Type")).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
  });

  it("requires reference or description", () => {
    expect(checkColumnMapping({ date: "date", amount: "amount", description: "memo" }, "Signed_Column").ok).toBe(true);
    expect(checkColumnMapping({ date: "date", amount: "amount" }, "Signed_Column")).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
  });

  it("treats a mapped header absent from the header row as unmapped", () => {
    const mapping = { date: "Date", amount: "Amount", reference: "Ref" };
    expect(checkColumnMapping(mapping, "Signed_Column", ["date", "AMOUNT", " ref "]).ok).toBe(true);
    expect(checkColumnMapping(mapping, "Signed_Column", ["date", "Monto", "ref"])).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
  });

  it("rejects one header used for two read fields with IMPORT_PROFILE_INVALID", () => {
    expect(checkColumnMapping({ ...base, debit: "Amount", credit: "amount" }, "Debit_Credit_Columns")).toEqual({
      ok: false,
      error: "IMPORT_PROFILE_INVALID",
    });
    // A field the layout ignores may repeat a header.
    expect(checkColumnMapping({ ...base, amount: "Amount", debit: "Amount" }, "Signed_Column").ok).toBe(true);
  });
});

describe("checkSignConvention (IMPORT_PROFILE_INVALID)", () => {
  it("rejects empty or missing Absolute_With_Type lists", () => {
    expect(checkSignConvention("Absolute_With_Type", { inflowTypeValues: [], outflowTypeValues: ["DR"] })).toEqual({
      ok: false,
      error: "IMPORT_PROFILE_INVALID",
    });
    expect(checkSignConvention("Absolute_With_Type", { inflowTypeValues: ["CR"] })).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
    expect(checkSignConvention("Absolute_With_Type", { inflowTypeValues: [" "], outflowTypeValues: ["DR"] })).toEqual({
      ok: false,
      error: "IMPORT_PROFILE_INVALID",
    });
  });

  it("rejects lists that overlap after trimming and case-folding", () => {
    expect(checkSignConvention("Absolute_With_Type", { inflowTypeValues: ["CR", "Abono"], outflowTypeValues: [" abono ", "DR"] })).toEqual({
      ok: false,
      error: "IMPORT_PROFILE_INVALID",
    });
    expect(checkSignConvention("Absolute_With_Type", { inflowTypeValues: ["CR", "Abono"], outflowTypeValues: ["DR", "Cargo"] }).ok).toBe(true);
  });

  it("requires an Inflow column for Debit_Credit_Columns only", () => {
    expect(checkSignConvention("Debit_Credit_Columns", {})).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
    expect(checkSignConvention("Debit_Credit_Columns", { inflowColumn: "credit" }).ok).toBe(true);
    expect(checkSignConvention("Signed_Column", {}).ok).toBe(true);
  });
});

describe("checkImportProfile", () => {
  it("maps schema failures to stable codes", () => {
    expect(checkImportProfile({ ...defaultBankProfile(), contractVersion: 2 })).toEqual({ ok: false, error: "UNSUPPORTED_CONTRACT_VERSION" });
    expect(checkImportProfile({ ...defaultBankProfile(), format: { ...defaultBankProfile().format, decimal: "'" } })).toEqual({
      ok: false,
      error: "FORMAT_PROFILE_INVALID",
    });
    expect(checkImportProfile({ ...defaultBankProfile(), layout: "Other" })).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
    expect(checkImportProfile(null)).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
  });

  it("applies the checks in a fixed order", () => {
    const sameSeparators = { ...absoluteProfile([], []), format: { ...defaultBankProfile().format, thousands: "." } };
    expect(checkImportProfile(sameSeparators)).toEqual({ ok: false, error: "FORMAT_PROFILE_INVALID" });
    const badTypes = { ...absoluteProfile(["X"], ["x"]), mapping: {} };
    expect(checkImportProfile(badTypes)).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
    expect(checkImportProfile({ ...absoluteProfile(["CR"], ["DR"]), mapping: {} })).toEqual({ ok: false, error: "MAPPING_INCOMPLETE" });
    expect(checkImportProfile(absoluteProfile(["CR"], ["DR"])).ok).toBe(true);
  });
});

describe("profileFingerprint", () => {
  const bank = proposeProfileAndMapping(BANK_HEADER, "bank").profile;

  it("is a lowercase hex SHA-256 that ignores the profile name", () => {
    const fingerprint = profileFingerprint(bank);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(profileFingerprint({ ...bank, name: "Renamed" })).toBe(fingerprint);
  });

  it("changes with every semantic field", () => {
    const fingerprint = profileFingerprint(bank);
    const variants: ImportProfile[] = [
      { ...bank, source: "ledger" },
      { ...bank, format: { ...bank.format, dateFormat: "DD/MM/YYYY" } },
      { ...bank, sign: { ...bank.sign, invertSign: true } },
      { ...bank, mapping: { ...bank.mapping, amount: "Valor" } },
      { ...bank, defaultCurrency: "USD" },
      { ...bank, defaultAccountScopeId: "DEMO-ACC-002" },
      { ...bank, zeroAmountPolicy: "accept-for-review" },
      { ...bank, layout: "Debit_Credit_Columns", mapping: { ...bank.mapping, debit: "Monto", credit: "Haber" } },
    ];
    for (const variant of variants) expect(profileFingerprint(variant)).not.toBe(fingerprint);
    expect(profileFingerprint(bank, "DEMO-ACC-002")).toBe(profileFingerprint({ ...bank, defaultAccountScopeId: "DEMO-ACC-002" }));
  });

  it("ignores fields the layout does not read and cosmetic differences", () => {
    const fingerprint = profileFingerprint(bank);
    expect(profileFingerprint({ ...bank, sign: { ...bank.sign, inflowColumn: "debit", inflowTypeValues: ["CR"] } })).toBe(fingerprint);
    expect(profileFingerprint({ ...bank, mapping: { ...bank.mapping, debit: "Debe" } })).toBe(fingerprint);
    expect(profileFingerprint({ ...bank, mapping: { ...bank.mapping, amount: " MONTO " } })).toBe(fingerprint);
    const sign: ImportProfile["sign"] = { invertSign: false };
    expect(profileFingerprint({ ...bank, sign: {} })).toBe(profileFingerprint({ ...bank, sign }));
    const a = absoluteProfile(["CR", "Abono"], ["DR"]);
    const b = absoluteProfile([" abono", "cr", "CR"], ["dr"]);
    expect(profileFingerprint(a)).toBe(profileFingerprint(b));
  });
});

describe("columnIndex", () => {
  it("finds a column by headerKey", () => {
    expect(columnIndex(["Fecha", " MONTO "], "monto")).toBe(1);
    expect(columnIndex(["Fecha"], "Monto")).toBeUndefined();
  });
});
