// Synthetic demo data and Expected_Results_Manifest (Requirements 12.1, 12.2, 12.3, 12.7; design §10).
//
// `generateDemo(seed)` is a pure function: it returns the bank CSV, the ledger
// CSV and the manifest as strings, byte-identical for the same seed. It reads
// no clock, no environment and no file, and imports no workspace package.
// `generate.mjs` is the CLI that writes the files.
//
// ## Scenario
//
// A fictitious company ("Andes Demo Trading S.A.S.", tax ID DEMO-NIT-…) with
// one bank account (DEMO-ACC-001, COP) for 2026-01-01..2026-03-31. Every name
// is invented; every account number and tax identifier starts with `DEMO-`.
//
// - Bank CSV: Default_Bank_Profile, Amount_Layout Signed_Column (positive =
//   inflow), headers Date, Transaction ID, Description, Reference, Amount, Currency.
// - Ledger CSV: Default_Ledger_Profile, Amount_Layout Debit_Credit_Columns
//   (debit = inflow), headers Posting Date, ID, Document Number, Concept,
//   Third Party, Third Party Tax ID, Debit, Credit, Currency.
//
// All headers are on the importer's documented synonym list, so
// `proposeProfileAndMapping` maps them without user edits (the manifest
// records the expected mapping). Third Party and Third Party Tax ID are not
// mapped; they only appear in Original_Values.
//
// ## Cases and isolation
//
// Each case is a small group of rows built for one outcome (see `buildCases`).
// Cases cannot interact with each other because:
// - every absolute amount is unique across both files, except where a case
//   shares it on purpose, so R1–R3 (equal Signed_Amount) only pair rows of one case;
// - every Normalized_Reference is unique across both files, except where a
//   case shares it on purpose, so R1, R2, R4, Reference_Collision and
//   Currency_Mismatch only involve rows of one case;
// - no description outside the fee cases contains a Fee_Keyword after
//   normalization (checked; for example "coffee" would contain FEE);
// - fee amounts are at most 45,000.00 COP; every other COP amount is at least
//   150,000.00 COP, above Fee_Max_Amount (50,000.00).
// The generator asserts these conditions and throws instead of writing data
// that would break them.
//
// ## Manifest
//
// Expected values come from the case construction, never from running the
// engine: the generator states which rule should pair which rows, and derives
// Movement_Status (Requirement 6.11) and the classification anomalies
// (Requirements 6.8, 6.9) from those stated Matches.
//
// Movements are identified by source and row number (`{ source, rowNumber }`),
// the 1-based record number in the file with the header as row 1. Movement_IDs
// are content hashes (file hash + profile fingerprint + row number); a
// consumer maps row numbers to Movement_IDs through `sourceRowNumber` of the
// imported movements. This keeps the generator independent of the workspace
// build.
//
// ## Bytes
//
// UTF-8 without byte order mark. CSV records are separated by LF ("\n") with
// no line break after the last record. The manifest is JSON with 2-space
// indentation and a final LF. `.gitattributes` keeps these files LF on checkout.

import { SeededRandom } from "./prng.mjs";

export const DEFAULT_SEED = 20261204;
export const GENERATOR_VERSION = 1;
export const MANIFEST_VERSION = 1;

export const BANK_FILE_NAME = "bank.csv";
export const LEDGER_FILE_NAME = "ledger.csv";
export const MANIFEST_FILE_NAME = "expected-results-manifest.json";

export const COMPANY = Object.freeze({
  name: "Andes Demo Trading S.A.S.",
  taxId: "DEMO-NIT-900123456-7",
  bankName: "Demo Andean Bank",
  bankAccountNumber: "DEMO-ACC-001",
  accountScopeId: "DEMO-ACC-001",
  currency: "COP",
  statementPeriod: Object.freeze({ from: "2026-01-01", to: "2026-03-31" }),
});

export const BANK_HEADER = Object.freeze(["Date", "Transaction ID", "Description", "Reference", "Amount", "Currency"]);
export const LEDGER_HEADER = Object.freeze([
  "Posting Date",
  "ID",
  "Document Number",
  "Concept",
  "Third Party",
  "Third Party Tax ID",
  "Debit",
  "Credit",
  "Currency",
]);

/** Column_Mapping that `proposeProfileAndMapping` is expected to propose for each header. */
const EXPECTED_MAPPING = Object.freeze({
  bank: {
    date: "Date",
    amount: "Amount",
    currency: "Currency",
    reference: "Reference",
    description: "Description",
    externalId: "Transaction ID",
  },
  ledger: {
    date: "Posting Date",
    debit: "Debit",
    credit: "Credit",
    currency: "Currency",
    reference: "Document Number",
    description: "Concept",
    externalId: "ID",
  },
});

// Default Rule_Config values the cases are built against (Requirement 6.12).
// Copied here on purpose so the generator needs no build; the manifest
// conformance test (task 7.2) fails if they drift from DEFAULT_RULE_CONFIG.
const FEE_KEYWORDS = Object.freeze(["COMISION", "COMMISSION", "FEE", "GMF", "4X1000", "CHARGE"]);
const DATE_TOLERANCE_DAYS = 3;
const AMOUNT_DIFFERENCE_LIMIT_COP = 500000n; // 5,000.00 COP in Minor_Units
const FEE_MAX_AMOUNT_COP = 5000000n; // 50,000.00 COP in Minor_Units

/**
 * The Rule_Config values above, exported only so the manifest conformance test
 * (tests/integration/demo-manifest.int.test.ts) can compare them with
 * DEFAULT_RULE_CONFIG. Changing them does not change the generated bytes by
 * itself; the cases are built against them.
 */
export const RULE_CONFIG_ASSUMPTIONS = Object.freeze({
  feeKeywords: FEE_KEYWORDS,
  dateToleranceDays: DATE_TOLERANCE_DAYS,
  // R3 cases are stated as Pending_Review, which assumes the R3 auto-accept flag is off.
  r3AutoAccept: false,
  amountDifferenceLimit: Object.freeze({ COP: AMOUNT_DIFFERENCE_LIMIT_COP }),
  feeMaxAmount: Object.freeze({ COP: FEE_MAX_AMOUNT_COP }),
});

/** Scales of the currencies used by the demo (default Currency_Table). */
const SCALES = Object.freeze({ COP: 2, USD: 2, EUR: 2 });

const RULE_CONFIDENCE = Object.freeze({
  R1_EXACT: "High",
  R2_REFERENCE: "Medium",
  R3_AMOUNT_DATE: "Low",
  R4_AMOUNT_DIFFERENCE: "Low",
});

/** Fictitious counterparties. Names are invented; tax IDs carry the DEMO- prefix. */
const COUNTERPARTIES = Object.freeze([
  { name: "Orion Demo Foods", taxId: "DEMO-NIT-800100101-1" },
  { name: "Lumen Demo Studio", taxId: "DEMO-NIT-800100202-2" },
  { name: "Nimbus Demo Logistics", taxId: "DEMO-NIT-800100303-3" },
  { name: "Cobalt Demo Textiles", taxId: "DEMO-NIT-800100404-4" },
  { name: "Polaris Demo Media", taxId: "DEMO-NIT-800100505-5" },
  { name: "Vega Demo Pharma", taxId: "DEMO-NIT-800100606-6" },
  { name: "Atlas Demo Builders", taxId: "DEMO-NIT-800100707-7" },
  { name: "Sierra Demo Energy", taxId: "DEMO-NIT-800100808-8" },
  { name: "Delta Demo Printing", taxId: "DEMO-NIT-800100909-9" },
  { name: "Andes Demo Hardware", taxId: "DEMO-NIT-800101010-0" },
]);
const PAYROLL_OPERATOR = Object.freeze({ name: "Pulse Demo Payroll Services", taxId: "DEMO-NIT-800101111-1" });

/** Amount ranges in COP Minor_Units (scale 2). */
const REGULAR_MIN = 15000000n; // 150,000.00
const REGULAR_MAX = 4800000000n; // 48,000,000.00
const FEE_MIN = 200000n; // 2,000.00
const FEE_MAX = 4500000n; // 45,000.00
const FOREIGN_MIN = 50000n; // 500.00 USD/EUR
const FOREIGN_MAX = 500000n; // 5,000.00 USD/EUR
const DIFFERENCE_MIN = 100n; // 1.00
const DIFFERENCE_MAX = AMOUNT_DIFFERENCE_LIMIT_COP; // 5,000.00

const FIRST_BASE_DAY = "2026-01-05";
const BASE_DAY_OFFSET_MIN = 3;
const BASE_DAY_OFFSET_MAX = 76; // base dates 2026-01-08..2026-03-22; case offsets stay inside Q1 2026

// ---------------------------------------------------------------- helpers

const MS_PER_DAY = 86400000;

function dayNumber(isoDate) {
  const [year, month, day] = isoDate.split("-").map((part) => Number.parseInt(part, 10));
  return Date.UTC(year, month - 1, day) / MS_PER_DAY;
}

function addDays(isoDate, days) {
  return new Date((dayNumber(isoDate) + days) * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Decimal string of signed Minor_Units at `scale`, bigint only (`-1234.50`). */
function formatMinorUnits(minorUnits, scale) {
  const negative = minorUnits < 0n;
  const absolute = negative ? -minorUnits : minorUnits;
  const sign = negative ? "-" : "";
  if (scale === 0) return `${sign}${absolute.toString()}`;
  const factor = 10n ** BigInt(scale);
  const integer = (absolute / factor).toString();
  const fraction = (absolute % factor).toString().padStart(scale, "0");
  return `${sign}${integer}.${fraction}`;
}

/** Normalized_Reference algorithm (Requirement glossary): NFKD, no marks, uppercase, A–Z and 0–9 only. */
function normalizeText(text) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function csvCell(value) {
  if (/[",\r\n]/.test(value) || value !== value.trim()) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

function csvText(header, records) {
  return [header, ...records].map((fields) => fields.map(csvCell).join(",")).join("\n");
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function absolute(value) {
  return value < 0n ? -value : value;
}

function fail(message) {
  throw new Error(`demo-generator: ${message}`);
}

// ---------------------------------------------------------------- builder

class DemoBuilder {
  constructor(rng) {
    this.rng = rng;
    this.cases = [];
    this.rows = [];
    this.rowsByKey = new Map();
    this.matches = [];
    this.anomalies = [];
    this.usedAmounts = new Set();
    this.usedReferences = new Set();
  }

  startCase(caseId, title) {
    this.cases.push({ caseId, title });
    return caseId;
  }

  baseDate() {
    return addDays(FIRST_BASE_DAY, this.rng.int(BASE_DAY_OFFSET_MIN, BASE_DAY_OFFSET_MAX));
  }

  party() {
    return this.rng.pick(COUNTERPARTIES);
  }

  /** Two different counterparties. */
  twoParties() {
    const first = this.party();
    let second = this.party();
    while (second === first) second = this.party();
    return [first, second];
  }

  /** A fresh absolute amount (Minor_Units) unused anywhere else in the data. */
  amount(min = REGULAR_MIN, max = REGULAR_MAX) {
    for (;;) {
      const value = this.rng.bigint(min, max);
      if (!this.usedAmounts.has(value)) {
        this.usedAmounts.add(value);
        return value;
      }
    }
  }

  /** A fresh base amount and a second amount `base ± difference`, both unused. */
  amountWithDifference(sign) {
    for (;;) {
      const base = this.rng.bigint(REGULAR_MIN, REGULAR_MAX);
      const difference = this.rng.bigint(DIFFERENCE_MIN, DIFFERENCE_MAX);
      const other = base + sign * difference;
      if (!this.usedAmounts.has(base) && !this.usedAmounts.has(other) && base !== other) {
        this.usedAmounts.add(base);
        this.usedAmounts.add(other);
        return { base, other };
      }
    }
  }

  /** A fresh reference `prefix` + `digits` random digits whose Normalized_Reference is unused. */
  reference(prefix, digits) {
    for (;;) {
      let number = "";
      for (let i = 0; i < digits; i += 1) number += String(this.rng.int(0, 9));
      const reference = `${prefix}${number}`;
      const key = normalizeText(reference);
      if (!this.usedReferences.has(key)) {
        this.usedReferences.add(key);
        return reference;
      }
    }
  }

  addRow(source, spec) {
    if (this.rowsByKey.has(spec.key)) fail(`duplicate row key ${spec.key}`);
    const row = {
      source,
      key: spec.key,
      caseId: spec.caseId,
      date: spec.date,
      description: spec.description,
      reference: spec.reference ?? "",
      minorUnits: spec.minorUnits,
      currency: spec.currency ?? "COP",
      party: spec.party,
      cells: spec.cells ?? {},
      expectedErrors: spec.expectedErrors ?? [],
      dropLastField: spec.dropLastField ?? false,
      fee: spec.fee ?? false,
      sequence: this.rows.length,
    };
    this.rows.push(row);
    this.rowsByKey.set(row.key, row);
    return row.key;
  }

  bank(spec) {
    return this.addRow("bank", spec);
  }

  ledger(spec) {
    return this.addRow("ledger", spec);
  }

  match(caseId, ruleId, status, bankKey, ledgerKey) {
    this.matches.push({ caseId, ruleId, status, bankKey, ledgerKey });
  }

  anomaly(caseId, type, keys) {
    this.anomalies.push({ caseId, type, keys });
  }
}

// ---------------------------------------------------------------- cases

/** Lowercase variant with a space instead of the first dash, so only the Normalized_Reference matches. */
function normalizedVariant(reference) {
  return reference.toLowerCase().replace("-", " ");
}

function buildCases(b) {
  const sign = (inflow) => (inflow ? 1n : -1n);

  // R1_EXACT: equal amount, equal date, equal Normalized_Reference → Auto_Reconciled.
  [
    { inflow: true, prefix: "FV-", digits: 4, variant: false },
    { inflow: false, prefix: "CE-", digits: 4, variant: true },
    { inflow: true, prefix: "RC-", digits: 4, variant: false },
  ].forEach((spec, index) => {
    const caseId = b.startCase(`R1-0${String(index + 1)}`, "R1_EXACT match, Auto_Reconciled");
    const party = b.party();
    const date = b.baseDate();
    const minorUnits = sign(spec.inflow) * b.amount();
    const reference = b.reference(spec.prefix, spec.digits);
    const bank = b.bank({
      key: `${caseId}/B`,
      caseId,
      date,
      description: spec.inflow ? `Transfer from ${party.name}` : `Payment to ${party.name}`,
      reference,
      minorUnits,
    });
    const ledger = b.ledger({
      key: `${caseId}/L`,
      caseId,
      date,
      description: spec.inflow ? `Customer receipt ${reference}` : `Supplier payment ${reference}`,
      reference: spec.variant ? normalizedVariant(reference) : reference,
      minorUnits,
      party,
    });
    b.match(caseId, "R1_EXACT", "Auto_Reconciled", bank, ledger);
  });

  // R2_REFERENCE: equal amount and reference, dates 1–3 days apart → Auto_Reconciled.
  [
    { inflow: true, prefix: "RC-", digits: 4, variant: false, offset: 1 },
    { inflow: true, prefix: "TRF-", digits: 5, variant: true, offset: -2 },
    { inflow: false, prefix: "CE-", digits: 4, variant: false, offset: 3 },
  ].forEach((spec, index) => {
    const caseId = b.startCase(`R2-0${String(index + 1)}`, "R2_REFERENCE match, Auto_Reconciled");
    const party = b.party();
    const ledgerDate = b.baseDate();
    const minorUnits = sign(spec.inflow) * b.amount();
    const reference = b.reference(spec.prefix, spec.digits);
    const bank = b.bank({
      key: `${caseId}/B`,
      caseId,
      date: addDays(ledgerDate, spec.offset),
      description: spec.inflow ? `Transfer from ${party.name}` : `Payment to ${party.name}`,
      reference,
      minorUnits,
    });
    const ledger = b.ledger({
      key: `${caseId}/L`,
      caseId,
      date: ledgerDate,
      description: spec.inflow ? `Customer receipt ${reference}` : `Supplier payment ${reference}`,
      reference: spec.variant ? normalizedVariant(reference) : reference,
      minorUnits,
      party,
    });
    b.match(caseId, "R2_REFERENCE", "Auto_Reconciled", bank, ledger);
  });

  // R3_AMOUNT_DATE: equal amount, dates within tolerance, references differ or
  // are missing → Pending_Review (r3AutoAccept is false by default).
  [
    { inflow: true, bankPrefix: undefined, ledgerPrefix: "FV-", offset: 1 },
    { inflow: true, bankPrefix: "TRF-", ledgerPrefix: "RC-", offset: -2 },
    { inflow: false, bankPrefix: undefined, ledgerPrefix: "CE-", offset: 3 },
  ].forEach((spec, index) => {
    const caseId = b.startCase(`R3-0${String(index + 1)}`, "R3_AMOUNT_DATE match, Pending_Review");
    const party = b.party();
    const ledgerDate = b.baseDate();
    const minorUnits = sign(spec.inflow) * b.amount();
    const bankReference = spec.bankPrefix === undefined ? "" : b.reference(spec.bankPrefix, 5);
    const ledgerReference = b.reference(spec.ledgerPrefix, 4);
    const bank = b.bank({
      key: `${caseId}/B`,
      caseId,
      date: addDays(ledgerDate, spec.offset),
      description: spec.inflow ? `Deposit ${party.name}` : `Debit transfer ${party.name}`,
      reference: bankReference,
      minorUnits,
    });
    const ledger = b.ledger({
      key: `${caseId}/L`,
      caseId,
      date: ledgerDate,
      description: spec.inflow ? `Customer receipt ${ledgerReference}` : `Supplier payment ${ledgerReference}`,
      reference: ledgerReference,
      minorUnits,
      party,
    });
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", bank, ledger);
  });

  // R4_AMOUNT_DIFFERENCE: equal reference and Direction, amounts differ by
  // 1.00–5,000.00 COP, dates within tolerance → Pending_Review + Amount_Difference.
  [
    { inflow: true, prefix: "FV-", variant: false, offset: 0, bankDelta: -1n, title: "bank received less than invoiced" },
    { inflow: false, prefix: "CE-", variant: true, offset: 1, bankDelta: 1n, title: "bank paid more than recorded" },
    { inflow: true, prefix: "RC-", variant: false, offset: -2, bankDelta: 1n, title: "bank received more than recorded" },
  ].forEach((spec, index) => {
    const caseId = b.startCase(`R4-0${String(index + 1)}`, `R4_AMOUNT_DIFFERENCE match, Pending_Review (${spec.title})`);
    const party = b.party();
    const ledgerDate = b.baseDate();
    const { base, other } = b.amountWithDifference(spec.bankDelta);
    const reference = b.reference(spec.prefix, 4);
    const bank = b.bank({
      key: `${caseId}/B`,
      caseId,
      date: addDays(ledgerDate, spec.offset),
      description: spec.inflow ? `Transfer from ${party.name}` : `Payment to ${party.name}`,
      reference,
      minorUnits: sign(spec.inflow) * other,
    });
    const ledger = b.ledger({
      key: `${caseId}/L`,
      caseId,
      date: ledgerDate,
      description: spec.inflow ? `Customer receipt ${reference}` : `Supplier payment ${reference}`,
      reference: spec.variant ? normalizedVariant(reference) : reference,
      minorUnits: sign(spec.inflow) * base,
      party,
    });
    b.match(caseId, "R4_AMOUNT_DIFFERENCE", "Pending_Review", bank, ledger);
    b.anomaly(caseId, "Amount_Difference", [bank, ledger]);
  });

  // PD-01: the ledger posted one receipt twice. Potential_Duplicate on the two
  // ledger rows; the bank row has two R1 candidates → Ambiguous_Match and two
  // Pending_Review R1 Matches.
  {
    const caseId = b.startCase("PD-01", "Ledger double posting: Potential_Duplicate and Ambiguous_Match");
    const party = b.party();
    const date = b.baseDate();
    const minorUnits = b.amount();
    const reference = b.reference("FV-", 4);
    const bank = b.bank({ key: `${caseId}/B`, caseId, date, description: `Transfer from ${party.name}`, reference, minorUnits });
    const ledgerSpec = { caseId, date, description: `Customer receipt ${reference}`, reference, minorUnits, party };
    const first = b.ledger({ ...ledgerSpec, key: `${caseId}/L1` });
    const second = b.ledger({ ...ledgerSpec, key: `${caseId}/L2` });
    b.anomaly(caseId, "Potential_Duplicate", [first, second]);
    b.anomaly(caseId, "Ambiguous_Match", [bank, first, second]);
    b.match(caseId, "R1_EXACT", "Pending_Review", bank, first);
    b.match(caseId, "R1_EXACT", "Pending_Review", bank, second);
  }

  // PD-02: the bank charged one card payment twice; nothing in the ledger.
  // Potential_Duplicate on the two bank rows; both stay unmatched.
  {
    const caseId = b.startCase("PD-02", "Bank duplicate charge: Potential_Duplicate, both unmatched");
    const party = b.party();
    const date = b.baseDate();
    const minorUnits = -b.amount();
    const reference = b.reference("POS-", 6);
    const bankSpec = { caseId, date, description: `Card payment ${party.name}`, reference, minorUnits };
    const first = b.bank({ ...bankSpec, key: `${caseId}/B1` });
    const second = b.bank({ ...bankSpec, key: `${caseId}/B2` });
    b.anomaly(caseId, "Potential_Duplicate", [first, second]);
  }

  // AMB-01: one bank deposit without reference, two ledger receipts with the
  // same amount inside the date window → Ambiguous_Match under R3.
  {
    const caseId = b.startCase("AMB-01", "One bank movement, two ledger candidates: Ambiguous_Match (R3)");
    const [partyA, partyB] = b.twoParties();
    const date = b.baseDate();
    const minorUnits = b.amount();
    const bank = b.bank({ key: `${caseId}/B`, caseId, date, description: `Deposit ${partyA.name}`, minorUnits });
    const refA = b.reference("FV-", 4);
    const refB = b.reference("FV-", 4);
    const first = b.ledger({ key: `${caseId}/L1`, caseId, date: addDays(date, -1), description: `Customer receipt ${refA}`, reference: refA, minorUnits, party: partyA });
    const second = b.ledger({ key: `${caseId}/L2`, caseId, date: addDays(date, 2), description: `Customer receipt ${refB}`, reference: refB, minorUnits, party: partyB });
    b.anomaly(caseId, "Ambiguous_Match", [bank, first, second]);
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", bank, first);
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", bank, second);
  }

  // AMB-02: one ledger payment, two bank payments without reference with the
  // same amount inside the date window → Ambiguous_Match under R3.
  {
    const caseId = b.startCase("AMB-02", "One ledger movement, two bank candidates: Ambiguous_Match (R3)");
    const [partyA, partyB] = b.twoParties();
    const date = b.baseDate();
    const minorUnits = -b.amount();
    const reference = b.reference("CE-", 4);
    const ledger = b.ledger({ key: `${caseId}/L`, caseId, date, description: `Supplier payment ${reference}`, reference, minorUnits, party: partyA });
    const first = b.bank({ key: `${caseId}/B1`, caseId, date: addDays(date, 1), description: `Payment to ${partyA.name}`, minorUnits });
    const second = b.bank({ key: `${caseId}/B2`, caseId, date: addDays(date, -2), description: `Payment to ${partyB.name}`, minorUnits });
    b.anomaly(caseId, "Ambiguous_Match", [ledger, first, second]);
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", first, ledger);
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", second, ledger);
  }

  // COL-01: two bank deposits reuse one batch reference (different amounts and
  // dates). Reference_Collision; the exact R1 pair is downgraded to
  // Pending_Review; the second deposit stays unmatched.
  {
    const caseId = b.startCase("COL-01", "Bank reference reused: Reference_Collision, R1 pair held for review");
    const [partyA, partyB] = b.twoParties();
    const date = b.baseDate();
    const reference = b.reference("LOTE-", 4);
    const firstAmount = b.amount();
    const secondAmount = b.amount();
    const first = b.bank({ key: `${caseId}/B1`, caseId, date, description: `Batch deposit ${partyA.name}`, reference, minorUnits: firstAmount });
    const second = b.bank({
      key: `${caseId}/B2`,
      caseId,
      date: addDays(date, 6),
      description: `Batch deposit ${partyB.name}`,
      reference: normalizedVariant(reference),
      minorUnits: secondAmount,
    });
    const ledger = b.ledger({ key: `${caseId}/L`, caseId, date, description: `Batch deposit ${reference}`, reference, minorUnits: firstAmount, party: partyA });
    b.anomaly(caseId, "Reference_Collision", [first, second]);
    b.match(caseId, "R1_EXACT", "Pending_Review", first, ledger);
  }

  // COL-02: two ledger payroll payments reuse one reference. Reference_Collision;
  // the R2 pair and the R3 pair are both held for review.
  {
    const caseId = b.startCase("COL-02", "Ledger reference reused: Reference_Collision, R2 and R3 pairs held for review");
    const date = b.baseDate();
    const reference = b.reference("NOM-", 4);
    const firstAmount = -b.amount();
    const secondAmount = -b.amount();
    const party = PAYROLL_OPERATOR;
    const firstLedger = b.ledger({ key: `${caseId}/L1`, caseId, date, description: `Payroll payment ${reference}`, reference, minorUnits: firstAmount, party });
    const secondLedger = b.ledger({
      key: `${caseId}/L2`,
      caseId,
      date: addDays(date, 6),
      description: `Payroll payment ${reference} second batch`,
      reference,
      minorUnits: secondAmount,
      party,
    });
    const firstBank = b.bank({ key: `${caseId}/B1`, caseId, date: addDays(date, 2), description: `Payroll transfer ${party.name}`, reference, minorUnits: firstAmount });
    const secondBank = b.bank({ key: `${caseId}/B2`, caseId, date: addDays(date, 7), description: "Payroll batch transfer", minorUnits: secondAmount });
    b.anomaly(caseId, "Reference_Collision", [firstLedger, secondLedger]);
    b.match(caseId, "R2_REFERENCE", "Pending_Review", firstBank, firstLedger);
    b.match(caseId, "R3_AMOUNT_DATE", "Pending_Review", secondBank, secondLedger);
  }

  // FEE-01..03: small bank outflows with a fee keyword and no ledger entry → Possible_Bank_Fee.
  ["Comisión manejo de cuenta", "GMF 4x1000", "Wire transfer fee"].forEach((description, index) => {
    const caseId = b.startCase(`FEE-0${String(index + 1)}`, "Bank fee not recorded in the ledger: Possible_Bank_Fee");
    b.bank({ key: `${caseId}/B`, caseId, date: b.baseDate(), description, minorUnits: -b.amount(FEE_MIN, FEE_MAX), fee: true });
  });

  // UB-01, UB-02: bank movements with no ledger counterpart → Unmatched_Bank_Movement.
  {
    const caseId = b.startCase("UB-01", "Bank inflow not recorded in the ledger: Unmatched_Bank_Movement");
    const party = b.party();
    b.bank({ key: `${caseId}/B`, caseId, date: b.baseDate(), description: `Transfer from ${party.name}`, reference: b.reference("TRF-", 5), minorUnits: b.amount() });
  }
  {
    const caseId = b.startCase("UB-02", "Bank outflow not recorded in the ledger: Unmatched_Bank_Movement");
    const party = b.party();
    b.bank({ key: `${caseId}/B`, caseId, date: b.baseDate(), description: `Card purchase ${party.name}`, reference: b.reference("POS-", 6), minorUnits: -b.amount() });
  }

  // UL-01, UL-02: ledger movements not yet in the bank → Unmatched_Ledger_Movement.
  {
    const caseId = b.startCase("UL-01", "Outstanding check: Unmatched_Ledger_Movement");
    const party = b.party();
    const reference = b.reference("CH-", 6);
    b.ledger({ key: `${caseId}/L`, caseId, date: b.baseDate(), description: `Check ${reference} issued`, reference, minorUnits: -b.amount(), party });
  }
  {
    const caseId = b.startCase("UL-02", "Deposit in transit: Unmatched_Ledger_Movement");
    const party = b.party();
    const reference = b.reference("RC-", 4);
    b.ledger({ key: `${caseId}/L`, caseId, date: b.baseDate(), description: `Deposit in transit ${reference}`, reference, minorUnits: b.amount(), party });
  }

  // CM-01, CM-02: same reference, bank row in a foreign currency, ledger in COP
  // → Currency_Mismatch, no Match; both movements stay unmatched.
  [
    { currency: "USD", inflow: false, prefix: "IMP-", bankText: "Import payment", ledgerText: "Import invoice payment" },
    { currency: "EUR", inflow: true, prefix: "EXP-", bankText: "Export receipt", ledgerText: "Export invoice receipt" },
  ].forEach((spec, index) => {
    const caseId = b.startCase(`CM-0${String(index + 1)}`, `Bank row in ${spec.currency}, ledger in COP: Currency_Mismatch`);
    const party = b.party();
    const date = b.baseDate();
    const reference = b.reference(spec.prefix, 4);
    const bank = b.bank({
      key: `${caseId}/B`,
      caseId,
      date,
      description: `${spec.bankText} ${party.name}`,
      reference,
      minorUnits: sign(spec.inflow) * b.amount(FOREIGN_MIN, FOREIGN_MAX),
      currency: spec.currency,
    });
    const ledger = b.ledger({
      key: `${caseId}/L`,
      caseId,
      date,
      description: `${spec.ledgerText} ${reference}`,
      reference,
      minorUnits: sign(spec.inflow) * b.amount(),
      party,
    });
    b.anomaly(caseId, "Currency_Mismatch", [bank, ledger]);
  });

  // VAL-B*: bank rows rejected with a Row_Error (Requirement 5.7).
  {
    const bankError = (caseId, title, extra) => {
      b.startCase(caseId, title);
      const party = b.party();
      b.bank({
        key: `${caseId}/B`,
        caseId,
        date: extra.date ?? b.baseDate(),
        description: `Transfer from ${party.name}`,
        reference: b.reference("TRF-", 5),
        minorUnits: b.amount(),
        ...extra,
      });
    };
    bankError("VAL-B1", "Non-existent date: DATE_INVALID", {
      date: "2026-02-30",
      expectedErrors: [{ column: "Date", code: "DATE_INVALID" }],
    });
    bankError("VAL-B2", "Amount in a regional format the profile does not use: AMOUNT_FORMAT_INVALID", {
      cells: { Amount: "1.234.567,89" },
      expectedErrors: [{ column: "Amount", code: "AMOUNT_FORMAT_INVALID" }],
    });
    bankError("VAL-B3", "Zero amount under the default reject policy: AMOUNT_ZERO", {
      cells: { Amount: "0.00" },
      expectedErrors: [{ column: "Amount", code: "AMOUNT_ZERO" }],
    });
    bankError("VAL-B4", "Currency not in the Currency_Table: CURRENCY_UNSUPPORTED", {
      cells: { Currency: "BRL" },
      expectedErrors: [{ column: "Currency", code: "CURRENCY_UNSUPPORTED" }],
    });
    bankError("VAL-B5", "Missing trailing field: COLUMN_COUNT_MISMATCH", {
      dropLastField: true,
      expectedErrors: [{ column: undefined, code: "COLUMN_COUNT_MISMATCH" }],
    });
  }

  // VAL-L*: ledger rows rejected with a Row_Error (Requirement 5.7).
  {
    const ledgerError = (caseId, title, extra) => {
      b.startCase(caseId, title);
      const reference = b.reference("CE-", 4);
      b.ledger({
        key: `${caseId}/L`,
        caseId,
        date: b.baseDate(),
        description: `Supplier payment ${reference}`,
        reference,
        minorUnits: -b.amount(),
        party: b.party(),
        ...extra,
      });
    };
    const value = formatMinorUnits(b.amount(), 2);
    ledgerError("VAL-L1", "Debit and credit both filled: DEBIT_CREDIT_BOTH_FILLED", {
      cells: { Debit: value, Credit: value },
      expectedErrors: [
        { column: "Debit", code: "DEBIT_CREDIT_BOTH_FILLED" },
        { column: "Credit", code: "DEBIT_CREDIT_BOTH_FILLED" },
      ],
    });
    ledgerError("VAL-L2", "Debit and credit both empty: DEBIT_CREDIT_BOTH_EMPTY", {
      cells: { Debit: "", Credit: "" },
      expectedErrors: [
        { column: "Debit", code: "DEBIT_CREDIT_BOTH_EMPTY" },
        { column: "Credit", code: "DEBIT_CREDIT_BOTH_EMPTY" },
      ],
    });
    ledgerError("VAL-L3", "Negative value in the debit column: NEGATIVE_IN_ABSOLUTE_COLUMN", {
      cells: { Debit: `-${formatMinorUnits(b.amount(), 2)}`, Credit: "" },
      expectedErrors: [{ column: "Debit", code: "NEGATIVE_IN_ABSOLUTE_COLUMN" }],
    });
    ledgerError("VAL-L4", "Three decimals for a scale-2 currency: PRECISION_EXCEEDS_SCALE", {
      cells: { Debit: "", Credit: `${formatMinorUnits(b.amount(), 2)}5` },
      expectedErrors: [{ column: "Credit", code: "PRECISION_EXCEEDS_SCALE" }],
    });
  }
}

// ---------------------------------------------------------------- rendering

function renderCells(row, externalId) {
  const scale = SCALES[row.currency];
  if (row.source === "bank") {
    const base = {
      Date: row.date,
      "Transaction ID": externalId,
      Description: row.description,
      Reference: row.reference,
      Amount: formatMinorUnits(row.minorUnits, scale),
      Currency: row.currency,
    };
    return BANK_HEADER.map((name) => row.cells[name] ?? base[name]);
  }
  const base = {
    "Posting Date": row.date,
    ID: externalId,
    "Document Number": row.reference,
    Concept: row.description,
    "Third Party": row.party.name,
    "Third Party Tax ID": row.party.taxId,
    Debit: row.minorUnits > 0n ? formatMinorUnits(row.minorUnits, scale) : "",
    Credit: row.minorUnits < 0n ? formatMinorUnits(-row.minorUnits, scale) : "",
    Currency: row.currency,
  };
  return LEDGER_HEADER.map((name) => row.cells[name] ?? base[name]);
}

/** Sorts one side by date (then construction order), assigns row numbers, External_IDs and cells. */
function layOut(rows, source) {
  const header = source === "bank" ? BANK_HEADER : LEDGER_HEADER;
  const sorted = rows.filter((row) => row.source === source).sort((a, b) => compareStrings(a.date, b.date) || a.sequence - b.sequence);
  return sorted.map((row, index) => {
    const externalId = source === "bank" ? `DEMO-TX-${String(index + 1).padStart(6, "0")}` : `DEMO-JE-${String(index + 1).padStart(5, "0")}`;
    const full = renderCells(row, externalId);
    const fields = row.dropLastField ? full.slice(0, -1) : full;
    // Row 1 is the header; data rows start at 2 (no blank lines, no embedded line breaks).
    return { ...row, rowNumber: index + 2, externalId, header, fields, full };
  });
}

// ---------------------------------------------------------------- manifest

function movementRef(row) {
  return { source: row.source, rowNumber: row.rowNumber };
}

function compareRefs(a, b) {
  return compareStrings(a.source, b.source) || a.rowNumber - b.rowNumber;
}

function moneyJson(minorUnits, currency) {
  return { minorUnits: minorUnits.toString(), currency, scale: SCALES[currency] };
}

function referenceMatchKind(bank, ledger) {
  return bank.reference.trim() === ledger.reference.trim() ? "Exact" : "Normalized";
}

function checkInvariants(builder, laidOut) {
  for (const row of laidOut) {
    if (row.fields.some((field) => /[\r\n]/.test(field))) fail(`${row.key}: line break in a cell would shift row numbers`);
    const normalized = normalizeText(row.description);
    const keyword = FEE_KEYWORDS.find((word) => normalized.includes(word));
    if (row.fee && (keyword === undefined || row.source !== "bank")) fail(`${row.key}: fee row needs a bank description with a Fee_Keyword`);
    if (!row.fee && keyword !== undefined) fail(`${row.key}: description "${row.description}" contains Fee_Keyword ${keyword}`);
    if (row.fee && !(row.minorUnits < 0n && -row.minorUnits <= FEE_MAX_AMOUNT_COP && row.currency === "COP")) fail(`${row.key}: fee amount out of range`);
    if (!row.fee && row.currency === "COP" && absolute(row.minorUnits) <= FEE_MAX_AMOUNT_COP) fail(`${row.key}: non-fee COP amount must exceed Fee_Max_Amount`);
  }
  for (const match of builder.matches) {
    const bank = builder.rowsByKey.get(match.bankKey);
    const ledger = builder.rowsByKey.get(match.ledgerKey);
    if (bank?.source !== "bank" || ledger?.source !== "ledger") fail(`${match.caseId}: match sides`);
    if (bank.currency !== ledger.currency) fail(`${match.caseId}: match currencies differ`);
    const days = Math.abs(dayNumber(bank.date) - dayNumber(ledger.date));
    const limit = match.ruleId === "R1_EXACT" ? 0 : DATE_TOLERANCE_DAYS;
    if (days > limit) fail(`${match.caseId}: date difference ${String(days)} exceeds ${String(limit)}`);
    const difference = absolute(bank.minorUnits - ledger.minorUnits);
    if (match.ruleId === "R4_AMOUNT_DIFFERENCE") {
      if (difference === 0n || difference > AMOUNT_DIFFERENCE_LIMIT_COP) fail(`${match.caseId}: R4 difference out of range`);
    } else if (difference !== 0n) fail(`${match.caseId}: ${match.ruleId} needs equal amounts`);
    if (match.ruleId !== "R3_AMOUNT_DATE" && normalizeText(bank.reference) !== normalizeText(ledger.reference)) fail(`${match.caseId}: references differ`);
    if (match.ruleId === "R3_AMOUNT_DATE" && bank.reference !== "" && normalizeText(bank.reference) === normalizeText(ledger.reference)) {
      fail(`${match.caseId}: an R3 pair must not share a reference`);
    }
  }
}

function buildManifest(seed, builder, bankRows, ledgerRows) {
  const laidOut = [...bankRows, ...ledgerRows];
  const byKey = new Map(laidOut.map((row) => [row.key, row]));
  const resolve = (key) => {
    const row = byKey.get(key);
    if (row === undefined) fail(`unknown row key ${key}`);
    if (row.expectedErrors.length > 0) fail(`${key} is a rejected row and cannot be part of a Match or Anomaly`);
    return row;
  };
  checkInvariants(builder, laidOut);

  // Row_Errors (originalValue is the rendered cell, exactly as written). Rows
  // are already in file order and each row lists its errors in header order.
  const rowErrors = [];
  for (const row of laidOut) {
    for (const expected of row.expectedErrors) {
      const error = { source: row.source, rowNumber: row.rowNumber, caseId: row.caseId, code: expected.code };
      if (expected.column !== undefined) {
        const index = row.header.indexOf(expected.column);
        if (index === -1) fail(`${row.key}: unknown column ${expected.column}`);
        error.column = expected.column;
        error.originalValue = row.fields[index] ?? "";
      }
      rowErrors.push(error);
    }
  }

  // Matches stated by the cases.
  const matches = builder.matches
    .map((match) => {
      const bank = resolve(match.bankKey);
      const ledger = resolve(match.ledgerKey);
      const entry = {
        caseId: match.caseId,
        ruleId: match.ruleId,
        status: match.status,
        confidenceLevel: RULE_CONFIDENCE[match.ruleId],
        bank: movementRef(bank),
        ledger: movementRef(ledger),
        amountDifference: moneyJson(bank.minorUnits - ledger.minorUnits, bank.currency),
        dateDifferenceDays: dayNumber(bank.date) - dayNumber(ledger.date),
      };
      if (match.ruleId !== "R3_AMOUNT_DATE") entry.referenceMatchKind = referenceMatchKind(bank, ledger);
      return entry;
    })
    .sort((a, b) => compareStrings(a.ruleId, b.ruleId) || a.bank.rowNumber - b.bank.rowNumber || a.ledger.rowNumber - b.ledger.rowNumber);

  // Movement_Status derived from the stated Matches (Requirement 6.11).
  const accepted = laidOut.filter((row) => row.expectedErrors.length === 0);
  const matchStatuses = new Map();
  for (const match of builder.matches) {
    for (const key of [match.bankKey, match.ledgerKey]) {
      const list = matchStatuses.get(key) ?? [];
      list.push(match.status);
      matchStatuses.set(key, list);
    }
  }
  const statusOf = (row) => {
    const statuses = matchStatuses.get(row.key) ?? [];
    if (statuses.includes("Auto_Reconciled")) return "Auto_Reconciled";
    if (statuses.includes("Pending_Review")) return "Pending_Review";
    return "Unmatched";
  };

  // Anomalies: stated by the cases, plus classification of movements without
  // any Match (Requirements 6.8, 6.9).
  const statedAnomalies = builder.anomalies.map((anomaly) => ({
    caseId: anomaly.caseId,
    type: anomaly.type,
    movements: anomaly.keys.map((key) => movementRef(resolve(key))).sort(compareRefs),
  }));
  const classified = accepted
    .filter((row) => !matchStatuses.has(row.key))
    .map((row) => ({
      caseId: row.caseId,
      type: row.fee ? "Possible_Bank_Fee" : row.source === "bank" ? "Unmatched_Bank_Movement" : "Unmatched_Ledger_Movement",
      movements: [movementRef(row)],
    }));
  for (const row of accepted) {
    if (row.fee && matchStatuses.has(row.key)) fail(`${row.key}: a fee row must have no Match`);
  }
  const anomalies = [...statedAnomalies, ...classified].sort(
    (a, b) => compareStrings(a.type, b.type) || compareRefs(a.movements[0], b.movements[0]) || a.movements.length - b.movements.length,
  );

  const movements = accepted
    .map((row) => ({
      source: row.source,
      rowNumber: row.rowNumber,
      caseId: row.caseId,
      externalId: row.externalId,
      date: row.date,
      signedAmount: moneyJson(row.minorUnits, row.currency),
      direction: row.minorUnits > 0n ? "Inflow" : "Outflow",
      originalAmountText: originalAmountText(row),
      originalReference: row.reference,
      normalizedReference: normalizeText(row.reference),
      description: row.description,
      movementStatus: statusOf(row),
    }))
    .sort(compareRefs);

  // DUPLICATE_ROW warnings (Requirement 5.10): the Potential_Duplicate groups, per file.
  const duplicateRowWarnings = statedAnomalies
    .filter((anomaly) => anomaly.type === "Potential_Duplicate")
    .map((anomaly) => ({ source: anomaly.movements[0].source, code: "DUPLICATE_ROW", rowNumbers: anomaly.movements.map((ref) => ref.rowNumber) }))
    .sort((a, b) => compareStrings(a.source, b.source) || a.rowNumbers[0] - b.rowNumbers[0]);

  const fileSummary = (rows, source) => {
    const rejected = rows.filter((row) => row.expectedErrors.length > 0).length;
    return {
      fileName: source === "bank" ? BANK_FILE_NAME : LEDGER_FILE_NAME,
      source,
      importProfile: source === "bank" ? "Default_Bank_Profile" : "Default_Ledger_Profile",
      amountLayout: source === "bank" ? "Signed_Column" : "Debit_Credit_Columns",
      signConvention: source === "bank" ? { invertSign: false } : { inflowColumn: "debit" },
      formatProfile: { delimiter: ",", decimal: ".", thousands: "", dateFormat: "YYYY-MM-DD" },
      defaultCurrency: "COP",
      accountScopeId: COMPANY.accountScopeId,
      header: [...(source === "bank" ? BANK_HEADER : LEDGER_HEADER)],
      expectedColumnMapping: { ...EXPECTED_MAPPING[source] },
      totalRows: rows.length,
      acceptedRows: rows.length - rejected,
      rejectedRows: rejected,
    };
  };

  const counts = {
    matchesByRule: countBy(matches, (match) => match.ruleId),
    matchesByStatus: countBy(matches, (match) => match.status),
    anomaliesByType: countBy(anomalies, (anomaly) => anomaly.type),
    movementStatusBySource: {
      bank: countBy(movements.filter((movement) => movement.source === "bank"), (movement) => movement.movementStatus),
      ledger: countBy(movements.filter((movement) => movement.source === "ledger"), (movement) => movement.movementStatus),
    },
    rowErrorsByCode: countBy(rowErrors, (error) => error.code),
    validationErrorRows: laidOut.filter((row) => row.expectedErrors.length > 0).length,
  };
  checkCoverage(counts);

  return {
    manifestVersion: MANIFEST_VERSION,
    generator: { name: "fiscalbridge-demo-generator", version: GENERATOR_VERSION, seed, prng: "mulberry32" },
    notice: "Demo with synthetic data. Not production financial software.",
    company: { ...COMPANY, statementPeriod: { ...COMPANY.statementPeriod } },
    ruleConfig: "DEFAULT_RULE_CONFIG",
    movementIdentification:
      "Movements are identified by source and rowNumber (1-based record number, header = row 1). Map them to Movement_IDs through sourceRowNumber of the imported movements.",
    files: { bank: fileSummary(bankRows, "bank"), ledger: fileSummary(ledgerRows, "ledger") },
    cases: builder.cases.map((entry) => ({ ...entry })),
    rowErrors,
    importWarnings: duplicateRowWarnings,
    movements,
    matches,
    anomalies,
    counts,
  };
}

function originalAmountText(row) {
  if (row.source === "bank") return row.fields[BANK_HEADER.indexOf("Amount")] ?? "";
  const debit = row.fields[LEDGER_HEADER.indexOf("Debit")] ?? "";
  const credit = row.fields[LEDGER_HEADER.indexOf("Credit")] ?? "";
  return debit !== "" ? debit : credit;
}

function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => compareStrings(a, b)));
}

/** Requirement 12.2 minimum case counts. */
function checkCoverage(counts) {
  for (const rule of ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"]) {
    if ((counts.matchesByRule[rule] ?? 0) < 3) fail(`Requirement 12.2: fewer than 3 ${rule} matches`);
  }
  for (const type of [
    "Potential_Duplicate",
    "Ambiguous_Match",
    "Reference_Collision",
    "Possible_Bank_Fee",
    "Unmatched_Bank_Movement",
    "Unmatched_Ledger_Movement",
    "Currency_Mismatch",
  ]) {
    if ((counts.anomaliesByType[type] ?? 0) < 2) fail(`Requirement 12.2: fewer than 2 ${type} anomalies`);
  }
  if (counts.validationErrorRows < 2) fail("Requirement 12.2: fewer than 2 Validation_Error rows");
}

// ---------------------------------------------------------------- entry point

/**
 * Generates the demo files for `seed` (integer 0..2^32-1).
 * Returns `{ bankCsv, ledgerCsv, manifestJson, manifest }`; the three strings
 * are byte-identical for the same seed.
 */
export function generateDemo(seed = DEFAULT_SEED) {
  const builder = new DemoBuilder(new SeededRandom(seed));
  buildCases(builder);
  const bankRows = layOut(builder.rows, "bank");
  const ledgerRows = layOut(builder.rows, "ledger");
  const manifest = buildManifest(seed, builder, bankRows, ledgerRows);
  return {
    bankCsv: csvText([...BANK_HEADER], bankRows.map((row) => row.fields)),
    ledgerCsv: csvText([...LEDGER_HEADER], ledgerRows.map((row) => row.fields)),
    manifestJson: `${JSON.stringify(manifest, null, 2)}\n`,
    manifest,
  };
}
