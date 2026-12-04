/**
 * Feature: fiscalbridge-ai, Property 5: Exact value preservation (no floating point)
 *
 * For all amounts within Amount_Text_Limits, including absolute Minor_Units
 * above 2^53, importing, reconciling, aggregating, serializing and exporting
 * preserve the exact value, and a JSON number in a Minor_Units field is
 * rejected with MINOR_UNITS_NOT_STRING.
 *
 * Pipeline per generated case:
 * 1. Build a bank CSV (Default_Bank_Profile, Signed_Column) and a ledger CSV
 *    (Default_Ledger_Profile, Debit_Credit_Columns, debit is the Inflow
 *    column). Amount texts come from `formatMinorUnits` over bigint, never
 *    from a JavaScript `number`.
 * 2. Import both: every Signed_Amount equals the generated bigint, and
 *    Original_Amount_Text and Original_Values keep the cell text.
 * 3. Reconcile with DEFAULT_RULE_CONFIG: exact pairs become R1 Matches,
 *    pairs with a small difference become R4 Matches; every Evidence
 *    Amount_Difference equals bank minus ledger exactly.
 * 4. Aggregate: summary totals equal an independent bigint oracle.
 * 5. Serialize Import_Results and the Reconciliation_Result: Minor_Units are
 *    base-10 strings equal to `bigint.toString()`, never JSON numbers, and
 *    parsing gives a deep-equal value. Replacing one string by a JSON number
 *    is rejected with MINOR_UNITS_NOT_STRING.
 * 6. Export: `normalized_amount` and `amount_difference` cells equal
 *    `formatMinorUnits` of the exact values and match `^-?\d+(\.\d+)?$`;
 *    re-importing the export gives the same Signed_Amounts.
 *
 * Each case uses one date slot per item (10 days apart, more than
 * Date_Tolerance_Days) and one unique reference per item, so the expected
 * Match and Movement_Status of every movement is known in advance.
 *
 * Workspace packages resolve through their `exports` (built `dist`); build
 * first (`npm run build` or `tsc -b`), as `npm run verify` does.
 *
 * **Validates: Requirements 4.12, 4.2, 4.9**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CURRENCY_TABLE,
  ImportResultSchema,
  ReconciliationResultSchema,
  formatMinorUnits,
  parseContractJson,
  serializeContract,
  type ImportResult,
  type Money,
  type Movement,
  type MovementStatus,
  type ReconciliationResult,
  type Scale,
} from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, amountDifferenceLimitOf, reconcile } from "@fiscalbridge/reconciliation-core";
import {
  EXPORT_COLUMNS,
  EXPORT_REIMPORT_MAPPING,
  defaultBankProfile,
  defaultLedgerProfile,
  exportCsv,
  importCsv,
  neutralizeTextCell,
  readCsv,
} from "@fiscalbridge/reconciliation-importers";
import { fcConfig } from "../../test-support/fc-config.js";

const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
const OPTIONS = { currencyTable: DEFAULT_CURRENCY_TABLE } as const;
const TWO_POW_53 = 2n ** 53n;
const EXPORT_AMOUNT_PATTERN = /^-?\d+(\.\d+)?$/;
const MAX_ITEMS = 24; // 3 date slots per month in 2026, 36 available.

const CURRENCIES = ["COP", "USD", "KWD", "JPY"] as const;
/** Currencies whose Amount_Text_Limits allow absolute Minor_Units above 2^53 (Scale ≥ 2). */
const LARGE_CURRENCIES = ["COP", "USD", "KWD"] as const;
type TestCurrency = (typeof CURRENCIES)[number];
const SCALE: Readonly<Record<TestCurrency, Scale>> = { COP: 2, USD: 2, KWD: 3, JPY: 0 };

type Kind = "pair" | "diff" | "bankOnly" | "ledgerOnly";
const KINDS: readonly Kind[] = ["pair", "diff", "bankOnly", "ledgerOnly"];

interface Item {
  readonly currency: TestCurrency;
  readonly kind: Kind;
  readonly bank: bigint | null;
  readonly ledger: bigint | null;
}

interface Case extends Item {
  readonly date: string;
  readonly reference: string;
  readonly description: string;
  readonly scale: Scale;
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** Largest absolute Minor_Units within Amount_Text_Limits: 15 integer digits plus Scale fractional digits. */
function maxMagnitude(scale: Scale): bigint {
  return 10n ** BigInt(15 + scale) - 1n;
}

/** Magnitudes biased towards values above 2^53, with edge values at 2^53 + 1 and the maximum. */
function magnitudeArb(currency: TestCurrency, min: bigint, forceLarge: boolean): fc.Arbitrary<bigint> {
  const max = maxMagnitude(SCALE[currency]);
  const any = fc.bigInt({ min, max });
  const largeMin = TWO_POW_53 + 1n > min ? TWO_POW_53 + 1n : min;
  if (largeMin > max) return any; // JPY (Scale 0) cannot exceed 2^53 within the limits.
  const large = fc.bigInt({ min: largeMin, max });
  const edges = fc.constantFrom(...[TWO_POW_53 + 1n, TWO_POW_53 + 3n, max - 1n, max].filter((v) => v >= largeMin));
  if (forceLarge) return fc.oneof({ arbitrary: large, weight: 3 }, { arbitrary: edges, weight: 1 });
  return fc.oneof({ arbitrary: large, weight: 6 }, { arbitrary: edges, weight: 2 }, { arbitrary: any, weight: 2 });
}

function itemArb(currencies: readonly TestCurrency[], kinds: readonly Kind[], forceLarge: boolean): fc.Arbitrary<Item> {
  return fc
    .record({ currency: fc.constantFrom(...currencies), kind: fc.constantFrom(...kinds), negative: fc.boolean() })
    .chain(({ currency, kind, negative }) => {
      const limit = amountDifferenceLimitOf(DEFAULT_RULE_CONFIG, currency);
      if (limit < 1n) throw new Error(`${currency} has no Amount_Difference_Limit in DEFAULT_RULE_CONFIG`);
      // An R4 ledger amount is the bank magnitude minus delta, so it stays non-zero with the same Direction.
      const min = kind === "diff" ? limit + 1n : 1n;
      return fc
        .record({ magnitude: magnitudeArb(currency, min, forceLarge), delta: fc.bigInt({ min: 1n, max: limit }) })
        .map(({ magnitude, delta }): Item => {
          const sign = negative ? -1n : 1n;
          const bank = kind === "ledgerOnly" ? null : sign * magnitude;
          const ledger = kind === "bankOnly" ? null : kind === "diff" ? sign * (magnitude - delta) : sign * magnitude;
          return { currency, kind, bank, ledger };
        });
    });
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Item i gets a date 10 days away from its neighbours, so no candidate crosses items. */
function slotDate(index: number): string {
  return `2026-${pad2(Math.floor(index / 3) + 1)}-${pad2(1 + 10 * (index % 3))}`;
}

/** The first item always has both sides and an amount above 2^53, so every case covers lossy territory. */
const casesArb: fc.Arbitrary<readonly Case[]> = fc
  .tuple(itemArb(LARGE_CURRENCIES, ["pair", "diff"], true), fc.array(itemArb(CURRENCIES, KINDS, false), { maxLength: MAX_ITEMS - 1 }))
  .map(([first, rest]) =>
    [first, ...rest].map((item, index) => ({
      ...item,
      date: slotDate(index),
      reference: `DEMO-REF-${String(index + 1).padStart(4, "0")}`,
      description: `Synthetic payment ${String(index + 1)}`,
      scale: SCALE[item.currency],
    })),
  );

// ------------------------------------------------------------------ CSV input

const BANK_MAPPING = { date: "date", amount: "amount", currency: "currency", reference: "reference", description: "description" };
const LEDGER_MAPPING = {
  date: "date",
  debit: "debit",
  credit: "credit",
  currency: "currency",
  reference: "reference",
  description: "description",
};

/** Bank cell: signed amount text (Signed_Column, Invert_Sign false). */
function bankText(c: Case, amount: bigint): string {
  return formatMinorUnits(amount, c.scale);
}

/** Ledger cell: absolute amount text in debit (inflow) or credit (outflow). */
function ledgerText(c: Case, amount: bigint): string {
  return formatMinorUnits(absolute(amount), c.scale);
}

function bankCsv(cases: readonly Case[]): string {
  const lines = ["date,amount,currency,reference,description"];
  for (const c of cases) {
    if (c.bank !== null) lines.push([c.date, bankText(c, c.bank), c.currency, c.reference, c.description].join(","));
  }
  return lines.join("\n");
}

function ledgerCsv(cases: readonly Case[]): string {
  const lines = ["date,debit,credit,currency,reference,description"];
  for (const c of cases) {
    if (c.ledger === null) continue;
    const text = ledgerText(c, c.ledger);
    const [debit, credit] = c.ledger > 0n ? [text, ""] : ["", text];
    lines.push([c.date, debit, credit, c.currency, c.reference, c.description].join(","));
  }
  return lines.join("\n");
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function importOrFail(text: string, profile: Parameters<typeof importCsv>[1], label: string): ImportResult {
  const imported = importCsv(bytesOf(text), profile, ACCOUNT_SCOPE_ID, OPTIONS);
  if (!imported.ok) throw new Error(`${label}: importCsv returned ${imported.error}`);
  return imported.value;
}

function expectMoney(money: Money | undefined, minorUnits: bigint, c: Pick<Case, "currency" | "scale">, label: string): void {
  expect(money, label).toBeDefined();
  if (money === undefined) return;
  expect(money.minorUnits, `${label}: minor units`).toBe(minorUnits);
  expect(money.currency, `${label}: currency`).toBe(c.currency);
  expect(money.scale, `${label}: scale`).toBe(c.scale);
}

// ------------------------------------------------------------- coverage counters

/** Generated amounts with absolute Minor_Units above 2^53. */
let aboveTwoPow53 = 0;
/** Generated amounts that a JavaScript `number` cannot represent exactly. */
let lossyAsNumber = 0;

function recordCoverage(amount: bigint): void {
  if (absolute(amount) > TWO_POW_53) aboveTwoPow53 += 1;
  // Test-only use of `Number`: it proves the generator reaches values that a
  // float round trip would corrupt. No production path converts amounts to
  // `number` (enforced on src by `scan-forbidden-apis`).
  if (BigInt(Number(amount)) !== amount) lossyAsNumber += 1;
}

// ----------------------------------------------------------------- the property

interface Expected {
  readonly c: Case;
  readonly side: "bank" | "ledger";
  readonly amount: bigint;
  readonly text: string;
}

function checkImport(imported: ImportResult, cases: readonly Case[], side: "bank" | "ledger"): Map<string, Expected> {
  const expected = cases.flatMap((c): Expected[] => {
    const amount = side === "bank" ? c.bank : c.ledger;
    if (amount === null) return [];
    return [{ c, side, amount, text: side === "bank" ? bankText(c, amount) : ledgerText(c, amount) }];
  });
  expect(imported.rowErrors, `${side} Row_Errors`).toEqual([]);
  expect(imported.acceptedRows, `${side} accepted rows`).toBe(expected.length);

  const byReference = new Map<string, Movement>(imported.movements.map((m) => [m.originalReference, m]));
  const byId = new Map<string, Expected>();
  for (const e of expected) {
    const movement = byReference.get(e.c.reference);
    expect(movement, `${side} movement ${e.c.reference}`).toBeDefined();
    if (movement === undefined) continue;
    const label = `${side} ${e.c.reference}`;
    expectMoney(movement.signedAmount, e.amount, e.c, `${label} Signed_Amount`);
    expect(movement.direction, `${label} Direction`).toBe(e.amount > 0n ? "Inflow" : "Outflow");
    expect(movement.originalAmountText, `${label} Original_Amount_Text`).toBe(e.text);
    const amountColumn = side === "bank" ? "amount" : e.amount > 0n ? "debit" : "credit";
    expect(movement.originalValues[amountColumn], `${label} Original_Values.${amountColumn}`).toBe(e.text);
    byId.set(movement.movementId, e);
  }
  return byId;
}

const EXPECTED_STATUS: Readonly<Record<Kind, MovementStatus>> = {
  pair: "Auto_Reconciled",
  diff: "Pending_Review",
  bankOnly: "Unmatched",
  ledgerOnly: "Unmatched",
};

/** Amount_Difference (bank minus ledger) of a paired item. */
function differenceOf(c: Case): bigint {
  if (c.bank === null || c.ledger === null) throw new Error(`${c.reference} is not a pair`);
  return c.bank - c.ledger;
}

function checkReconciliation(result: ReconciliationResult, byId: ReadonlyMap<string, Expected>, cases: readonly Case[]): void {
  for (const [movementId, e] of byId) {
    expect(result.movementStatus[movementId], `${e.side} ${e.c.reference} Movement_Status`).toBe(EXPECTED_STATUS[e.c.kind]);
  }

  const paired = cases.filter((c) => c.kind === "pair" || c.kind === "diff");
  expect(result.matches, "one Match per paired item").toHaveLength(paired.length);
  for (const match of result.matches) {
    const bank = byId.get(match.bankMovementId);
    const ledger = byId.get(match.ledgerMovementId);
    expect(bank?.c.reference, `${match.matchId} pairs one item`).toBe(ledger?.c.reference);
    if (bank === undefined) continue;
    expect(match.ruleId, `${bank.c.reference} rule`).toBe(bank.c.kind === "pair" ? "R1_EXACT" : "R4_AMOUNT_DIFFERENCE");
    expectMoney(match.evidence.amountDifference, differenceOf(bank.c), bank.c, `${match.matchId} Amount_Difference`);
  }
  for (const anomaly of result.anomalies) {
    const difference = anomaly.evidence.amountDifference;
    if (difference === undefined) continue;
    const first = anomaly.movementIds[0];
    const e = first === undefined ? undefined : byId.get(first);
    expect(e, `${anomaly.anomalyId} movement`).toBeDefined();
    if (e !== undefined) expectMoney(difference, differenceOf(e.c), e.c, `${anomaly.anomalyId} Amount_Difference`);
  }

  // Aggregation: independent bigint oracle per currency.
  const currencies = [...new Set(cases.map((c) => c.currency))].sort();
  expect(Object.keys(result.summaryByCurrency).sort(), "summary currencies").toEqual(currencies);
  for (const currency of currencies) {
    const of = cases.filter((c) => c.currency === currency);
    const ref = of[0];
    const summary = result.summaryByCurrency[currency];
    expect(summary, `${currency} summary`).toBeDefined();
    if (summary === undefined || ref === undefined) continue;
    const sum = (list: readonly Case[], side: "bank" | "ledger") =>
      list.reduce((total, c) => total + absolute((side === "bank" ? c.bank : c.ledger) ?? 0n), 0n);
    const withBank = of.filter((c) => c.bank !== null);
    const withLedger = of.filter((c) => c.ledger !== null);
    expectMoney(summary.bankTotal, sum(withBank, "bank"), ref, `${currency} bankTotal`);
    expectMoney(summary.ledgerTotal, sum(withLedger, "ledger"), ref, `${currency} ledgerTotal`);
    expectMoney(summary.reconciledAmount, sum(withBank.filter((c) => c.kind === "pair"), "bank"), ref, `${currency} reconciledAmount`);
    expectMoney(summary.pendingAmount, sum(withBank.filter((c) => c.kind !== "pair"), "bank"), ref, `${currency} pendingAmount`);
    for (const status of ["Auto_Reconciled", "Pending_Review", "Unmatched"] as const) {
      const bankList = withBank.filter((c) => EXPECTED_STATUS[c.kind] === status);
      const ledgerList = withLedger.filter((c) => EXPECTED_STATUS[c.kind] === status);
      expectMoney(summary.bankByStatus[status].total, sum(bankList, "bank"), ref, `${currency} bank ${status} total`);
      expectMoney(summary.ledgerByStatus[status].total, sum(ledgerList, "ledger"), ref, `${currency} ledger ${status} total`);
    }
  }
}

/** Minimal JSON views used to read Minor_Units exactly as serialized. */
interface MoneyJsonView {
  readonly minorUnits: unknown;
}
interface ImportJsonView {
  readonly movements: readonly { readonly movementId: string; readonly signedAmount: MoneyJsonView }[];
}
interface ResultJsonView {
  readonly matches: readonly { readonly matchId: string; readonly bankMovementId: string; readonly evidence: { readonly amountDifference?: MoneyJsonView } }[];
  readonly summaryByCurrency: Readonly<Record<string, { readonly bankTotal: MoneyJsonView; readonly ledgerTotal: MoneyJsonView }>>;
}

/** A JSON number right after a `minorUnits` key (the serializer must always write strings). */
const MINOR_UNITS_AS_NUMBER = /"minorUnits"\s*:\s*[-\d]/;

function checkImportSerialization(imported: ImportResult, byId: ReadonlyMap<string, Expected>, label: string): void {
  const serialized = serializeContract(ImportResultSchema, imported);
  expect(serialized.ok, `${label} serializes`).toBe(true);
  if (!serialized.ok) return;
  const text = serialized.value;
  expect(text, `${label} JSON has no numeric minorUnits`).not.toMatch(MINOR_UNITS_AS_NUMBER);
  const view = JSON.parse(text) as ImportJsonView;
  for (const movement of view.movements) {
    const e = byId.get(movement.movementId);
    expect(e, `${label} ${movement.movementId}`).toBeDefined();
    if (e !== undefined) expect(movement.signedAmount.minorUnits, `${label} ${e.c.reference} JSON minorUnits`).toBe(e.amount.toString());
  }
  const parsed = parseContractJson(ImportResultSchema, text);
  expect(parsed.ok, `${label} parses back`).toBe(true);
  if (parsed.ok) expect(parsed.value, `${label} round trip`).toEqual(imported);

  // A JSON number in a Minor_Units field is rejected (Requirement 4.2).
  const withNumber = text.replace(/"minorUnits":"(-?\d+)"/, '"minorUnits":$1');
  expect(withNumber, `${label} mutation applied`).not.toBe(text);
  const rejected = parseContractJson(ImportResultSchema, withNumber);
  expect(rejected.ok, `${label} JSON number rejected`).toBe(false);
  if (!rejected.ok) {
    expect(rejected.issues, `${label} issue code`).toContainEqual(
      expect.objectContaining({ code: "MINOR_UNITS_NOT_STRING", path: "movements.0.signedAmount.minorUnits" }),
    );
  }
}

function checkResultSerialization(result: ReconciliationResult, byId: ReadonlyMap<string, Expected>, cases: readonly Case[]): void {
  const serialized = serializeContract(ReconciliationResultSchema, result);
  expect(serialized.ok, "Reconciliation_Result serializes").toBe(true);
  if (!serialized.ok) return;
  const text = serialized.value;
  expect(text, "Reconciliation_Result JSON has no numeric minorUnits").not.toMatch(MINOR_UNITS_AS_NUMBER);
  const view = JSON.parse(text) as ResultJsonView;
  for (const match of view.matches) {
    const e = byId.get(match.bankMovementId);
    if (e === undefined) continue;
    expect(match.evidence.amountDifference?.minorUnits, `${match.matchId} JSON Amount_Difference`).toBe(differenceOf(e.c).toString());
  }
  for (const currency of Object.keys(view.summaryByCurrency)) {
    const of = cases.filter((c) => c.currency === currency);
    const bankTotal = of.reduce((t, c) => t + absolute(c.bank ?? 0n), 0n);
    const ledgerTotal = of.reduce((t, c) => t + absolute(c.ledger ?? 0n), 0n);
    expect(view.summaryByCurrency[currency]?.bankTotal.minorUnits, `${currency} JSON bankTotal`).toBe(bankTotal.toString());
    expect(view.summaryByCurrency[currency]?.ledgerTotal.minorUnits, `${currency} JSON ledgerTotal`).toBe(ledgerTotal.toString());
  }
  const parsed = parseContractJson(ReconciliationResultSchema, text);
  expect(parsed.ok, "Reconciliation_Result parses back").toBe(true);
  if (parsed.ok) expect(parsed.value, "Reconciliation_Result round trip").toEqual(result);
}

function checkExport(bankImport: ImportResult, ledgerImport: ImportResult, result: ReconciliationResult, byId: ReadonlyMap<string, Expected>): void {
  const csv = exportCsv({ bankImport, ledgerImport }, result);
  const exportBytes = bytesOf(csv);
  const parsed = readCsv(exportBytes, ",");
  expect(parsed.ok, "export parses").toBe(true);
  if (!parsed.ok) return;
  expect(parsed.value.header.fields, "export header").toEqual([...EXPORT_COLUMNS]);
  expect(parsed.value.rows, "one export row per movement").toHaveLength(byId.size);
  const column = (name: (typeof EXPORT_COLUMNS)[number]): number => EXPORT_COLUMNS.indexOf(name);

  const expectedByRow = new Map<number, Expected>();
  for (const row of parsed.value.rows) {
    const cell = (name: (typeof EXPORT_COLUMNS)[number]): string => row.fields[column(name)] ?? "<missing>";
    const e = byId.get(cell("movement_id"));
    expect(e, `export row ${String(row.rowNumber)} movement`).toBeDefined();
    if (e === undefined) continue;
    expectedByRow.set(row.rowNumber, e);
    const label = `export ${e.side} ${e.c.reference}`;
    const normalized = cell("normalized_amount");
    expect(normalized, `${label} normalized_amount`).toBe(formatMinorUnits(e.amount, e.c.scale));
    expect(normalized, `${label} normalized_amount pattern`).toMatch(EXPORT_AMOUNT_PATTERN);
    const difference = cell("amount_difference");
    if (e.c.kind === "pair" || e.c.kind === "diff") {
      expect(difference, `${label} amount_difference`).toBe(formatMinorUnits(differenceOf(e.c), e.c.scale));
      expect(difference, `${label} amount_difference pattern`).toMatch(EXPORT_AMOUNT_PATTERN);
    } else {
      expect(difference, `${label} amount_difference`).toBe("");
    }
    expect(cell("original_amount_text"), `${label} original_amount_text`).toBe(neutralizeTextCell(e.text));
    expect(cell("currency"), `${label} currency`).toBe(e.c.currency);
  }

  // Re-import the export (Signed_Column on normalized_amount, Default_Format_Profile).
  const reimported = importCsv(exportBytes, defaultBankProfile({ ...EXPORT_REIMPORT_MAPPING }), ACCOUNT_SCOPE_ID, OPTIONS);
  expect(reimported.ok, reimported.ok ? "" : `re-import returned ${reimported.error}`).toBe(true);
  if (!reimported.ok) return;
  expect(reimported.value.rowErrors, "re-import Row_Errors").toEqual([]);
  expect(reimported.value.movements, "re-import movements").toHaveLength(byId.size);
  for (const movement of reimported.value.movements) {
    const e = expectedByRow.get(movement.sourceRowNumber);
    expect(e, `re-import row ${String(movement.sourceRowNumber)}`).toBeDefined();
    if (e !== undefined) expectMoney(movement.signedAmount, e.amount, e.c, `re-import ${e.side} ${e.c.reference} Signed_Amount`);
  }
}

function checkExactValues(cases: readonly Case[]): void {
  for (const c of cases) {
    if (c.bank !== null) recordCoverage(c.bank);
    if (c.ledger !== null) recordCoverage(c.ledger);
  }

  const bankImport = importOrFail(bankCsv(cases), defaultBankProfile(BANK_MAPPING), "bank");
  const ledgerImport = importOrFail(ledgerCsv(cases), defaultLedgerProfile(LEDGER_MAPPING), "ledger");
  const bankById = checkImport(bankImport, cases, "bank");
  const ledgerById = checkImport(ledgerImport, cases, "ledger");
  const byId = new Map<string, Expected>([...bankById, ...ledgerById]);

  const reconciled = reconcile(bankImport.movements, ledgerImport.movements, DEFAULT_RULE_CONFIG, OPTIONS);
  expect(reconciled.ok, reconciled.ok ? "" : `reconcile returned ${reconciled.error}`).toBe(true);
  if (!reconciled.ok) return;
  const result = reconciled.value;

  checkReconciliation(result, byId, cases);
  checkImportSerialization(bankImport, bankById, "bank Import_Result");
  checkImportSerialization(ledgerImport, ledgerById, "ledger Import_Result");
  checkResultSerialization(result, byId, cases);
  checkExport(bankImport, ledgerImport, result, byId);
}

describe("Feature: fiscalbridge-ai, Property 5: Exact value preservation (no floating point)", () => {
  it("test scales agree with the default Currency_Table", () => {
    for (const currency of CURRENCIES) {
      const scale = DEFAULT_CURRENCY_TABLE.scaleOf(currency);
      expect(scale.ok && scale.value, currency).toBe(SCALE[currency]);
    }
  });

  it("import → reconcile → aggregate → serialize → export preserves every amount exactly, above 2^53 included", () => {
    aboveTwoPow53 = 0;
    lossyAsNumber = 0;
    fc.assert(fc.property(casesArb, checkExactValues), fcConfig);
    // Every case has at least one amount above 2^53, and the generator reaches
    // values a float round trip would corrupt.
    expect(aboveTwoPow53).toBeGreaterThanOrEqual(fcConfig.numRuns);
    expect(lossyAsNumber).toBeGreaterThan(0);
  });
});
