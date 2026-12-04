// Demo manifest conformance (Requirements 12.1, 12.4; design §10).
//
// 1. Reproducibility: the Demo_Generator returns byte-identical files for one
//    seed, and the committed fixtures equal the generator output byte for byte
//    (a stale fixture fails here; regenerate with `npm run demo:gen`).
// 2. Conformance: importing the CSVs with the proposed default Import_Profiles
//    and reconciling with DEFAULT_RULE_CONFIG yields exactly the manifest:
//    Row_Errors, DUPLICATE_ROW warnings, row counts, normalized movements,
//    Movement_Status, Matches (pair, rule, status, Confidence_Level,
//    Amount_Difference, Date_Difference_Days, Reference_Match_Kind), Anomalies
//    (type and involved movements), counts and per-currency summary figures.
//
// The manifest names movements by `{ source, rowNumber }`; Movement_IDs are
// mapped back through `sourceRowNumber` of the imported movements.
// Workspace packages resolve through their `exports` (built `dist`), so the
// packages must be built first (`npm run build` or `tsc -b`, as in `npm run verify`).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CURRENCY_TABLE,
  type ImportResult,
  type Money,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, feeMaxAmountOf, amountDifferenceLimitOf, reconcile } from "@fiscalbridge/reconciliation-core";
import { importCsv, proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import {
  BANK_FILE_NAME,
  DEFAULT_SEED,
  LEDGER_FILE_NAME,
  MANIFEST_FILE_NAME,
  RULE_CONFIG_ASSUMPTIONS,
  generateDemo,
  type DemoManifest,
  type DemoMoney,
  type DemoMovementRef,
  type DemoSource,
} from "../../scripts/demo-generator/demo-data.mjs";

const REPO_ROOT = new URL("../../", import.meta.url);
const SOURCES: readonly DemoSource[] = ["bank", "ledger"];
const FILE_NAMES: Readonly<Record<DemoSource, string>> = { bank: BANK_FILE_NAME, ledger: LEDGER_FILE_NAME };

/** Raw bytes of a repository file (Buffer, no text decoding or line-ending conversion). */
function readRepoBytes(relativePath: string): Buffer {
  return readFileSync(new URL(relativePath, REPO_ROOT));
}

function utf8(text: string): Buffer {
  return Buffer.from(text, "utf8");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRefs(a: DemoMovementRef, b: DemoMovementRef): number {
  return compareText(a.source, b.source) || a.rowNumber - b.rowNumber;
}

function moneyJson(money: Money): DemoMoney {
  return { minorUnits: money.minorUnits.toString(), currency: money.currency, scale: money.scale };
}

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => compareText(a, b)));
}

/** Copy of a manifest entry without its `caseId` (documentation only, not an engine field). */
function withoutCaseId<T extends { readonly caseId: string }>(item: T): Omit<T, "caseId"> {
  return Object.fromEntries(Object.entries(item).filter(([key]) => key !== "caseId")) as Omit<T, "caseId">;
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

interface Pipeline {
  readonly imports: Readonly<Record<DemoSource, ImportResult>>;
  readonly result: ReconciliationResult;
  readonly refOf: (movementId: string) => DemoMovementRef;
  readonly proposed: Readonly<Record<DemoSource, ReturnType<typeof proposeProfileAndMapping>>>;
}

/** Import both files with the proposed default profiles and reconcile with DEFAULT_RULE_CONFIG. */
function runPipeline(bytes: Readonly<Record<DemoSource, Uint8Array>>, manifest: DemoManifest): Pipeline {
  const importOne = (source: DemoSource) => {
    const parsed = readCsv(bytes[source], manifest.files[source].formatProfile.delimiter);
    if (!parsed.ok) throw new Error(`${source}: readCsv failed with ${parsed.error}`);
    const proposed = proposeProfileAndMapping(parsed.value.header.fields, source);
    const imported = importCsv(bytes[source], proposed.profile, manifest.files[source].accountScopeId, {
      currencyTable: DEFAULT_CURRENCY_TABLE,
    });
    if (!imported.ok) throw new Error(`${source}: importCsv failed with ${imported.error}`);
    return { proposed, imported: imported.value };
  };
  const bank = importOne("bank");
  const ledger = importOne("ledger");

  const refs = new Map<string, DemoMovementRef>();
  for (const [source, imported] of [["bank", bank.imported], ["ledger", ledger.imported]] as const) {
    for (const movement of imported.movements) {
      refs.set(movement.movementId, { source, rowNumber: movement.sourceRowNumber });
    }
  }
  const reconciled = reconcile(bank.imported.movements, ledger.imported.movements, DEFAULT_RULE_CONFIG, {
    currencyTable: DEFAULT_CURRENCY_TABLE,
  });
  if (!reconciled.ok) throw new Error(`reconcile failed with ${reconciled.error}`);
  return {
    imports: { bank: bank.imported, ledger: ledger.imported },
    proposed: { bank: bank.proposed, ledger: ledger.proposed },
    result: reconciled.value,
    refOf: (movementId) => {
      const ref = refs.get(movementId);
      if (ref === undefined) throw new Error(`Movement_ID ${movementId} is not an imported movement`);
      return ref;
    },
  };
}

/** Asserts that the import and reconciliation outcome equals the manifest, field by field. */
function expectConformance(pipeline: Pipeline, manifest: DemoManifest): void {
  const { imports, result, refOf, proposed } = pipeline;

  // Import profiles, mapping and row counts.
  for (const source of SOURCES) {
    const file = manifest.files[source];
    const { profile, mapping } = proposed[source];
    expect(mapping, `${source} Column_Mapping`).toEqual(file.expectedColumnMapping);
    expect(profile.layout, `${source} Amount_Layout`).toBe(file.amountLayout);
    expect(profile.sign, `${source} Sign_Convention`).toMatchObject(file.signConvention);
    expect(profile.format, `${source} Format_Profile`).toEqual(file.formatProfile);
    expect(profile.defaultCurrency, `${source} default currency`).toBe(file.defaultCurrency);
    const imported = imports[source];
    expect(imported.accountScopeId).toBe(file.accountScopeId);
    expect(
      { totalRows: imported.totalRows, acceptedRows: imported.acceptedRows, rejectedRows: imported.rejectedRows },
      `${source} row counts`,
    ).toEqual({ totalRows: file.totalRows, acceptedRows: file.acceptedRows, rejectedRows: file.rejectedRows });
  }

  // Row_Errors.
  const rowErrorOrder = (e: { source: string; rowNumber: number; column?: string | undefined }) =>
    `${e.source}/${String(e.rowNumber).padStart(6, "0")}/${e.column ?? ""}`;
  const actualRowErrors = SOURCES.flatMap((source) =>
    imports[source].rowErrors.map((error) => ({
      source,
      rowNumber: error.rowNumber,
      code: error.code,
      column: error.column,
      originalValue: error.originalValue,
    })),
  ).sort((a, b) => compareText(rowErrorOrder(a), rowErrorOrder(b)));
  const expectedRowErrors = manifest.rowErrors
    .map((error) => ({
      source: error.source,
      rowNumber: error.rowNumber,
      code: error.code,
      column: error.column,
      originalValue: error.originalValue,
    }))
    .sort((a, b) => compareText(rowErrorOrder(a), rowErrorOrder(b)));
  expect(actualRowErrors, "Row_Errors").toEqual(expectedRowErrors);

  // DUPLICATE_ROW warnings.
  const actualWarnings = SOURCES.flatMap((source) =>
    imports[source].warnings.map((warning) => ({ source, code: warning.code, rowNumbers: [...warning.rowNumbers] })),
  ).sort((a, b) => compareText(a.source, b.source) || (a.rowNumbers[0] ?? 0) - (b.rowNumbers[0] ?? 0));
  expect(actualWarnings, "import warnings").toEqual(manifest.importWarnings);

  // Accepted movements, normalized values and Movement_Status.
  const actualMovements = SOURCES.flatMap((source) =>
    imports[source].movements.map((movement) => ({
      source,
      rowNumber: movement.sourceRowNumber,
      externalId: movement.externalId,
      date: movement.date,
      signedAmount: moneyJson(movement.signedAmount),
      direction: movement.direction,
      originalAmountText: movement.originalAmountText,
      originalReference: movement.originalReference,
      normalizedReference: movement.normalizedReference,
      description: movement.description,
      movementStatus: result.movementStatus[movement.movementId],
    })),
  ).sort(compareRefs);
  const expectedMovements = manifest.movements.map(withoutCaseId);
  expect(actualMovements, "movements and Movement_Status").toEqual(expectedMovements);
  expect(Object.keys(result.movementStatus)).toHaveLength(actualMovements.length);

  // Matches.
  const actualMatches = result.matches
    .map((match) => {
      const kind = match.evidence.comparedFields.referenceMatchKind;
      if (match.evidence.amountDifference === undefined) throw new Error(`${match.matchId}: no Amount_Difference`);
      return {
        ruleId: match.ruleId,
        status: match.status,
        confidenceLevel: match.confidenceLevel,
        bank: refOf(match.bankMovementId),
        ledger: refOf(match.ledgerMovementId),
        amountDifference: moneyJson(match.evidence.amountDifference),
        dateDifferenceDays: match.evidence.dateDifferenceDays,
        ...(kind === undefined ? {} : { referenceMatchKind: kind }),
      };
    })
    .sort((a, b) => compareText(a.ruleId, b.ruleId) || a.bank.rowNumber - b.bank.rowNumber || a.ledger.rowNumber - b.ledger.rowNumber);
  const expectedMatches = manifest.matches.map(withoutCaseId);
  expect(actualMatches, "Matches").toEqual(expectedMatches);

  // Anomalies: type and involved movements.
  const anomalyOrder = (a: { type: string; movements: readonly DemoMovementRef[] }, b: typeof a): number => {
    const [firstA, firstB] = [a.movements[0], b.movements[0]];
    const byFirst = firstA !== undefined && firstB !== undefined ? compareRefs(firstA, firstB) : 0;
    return compareText(a.type, b.type) || byFirst || a.movements.length - b.movements.length;
  };
  const actualAnomalies = result.anomalies
    .map((anomaly) => ({ type: anomaly.type, movements: anomaly.movementIds.map(refOf).sort(compareRefs) }))
    .sort(anomalyOrder);
  const expectedAnomalies = manifest.anomalies.map(withoutCaseId);
  expect(actualAnomalies, "Anomalies").toEqual(expectedAnomalies);

  // Manifest counts recomputed from the engine output.
  expect(
    {
      matchesByRule: countBy(actualMatches, (match) => match.ruleId),
      matchesByStatus: countBy(actualMatches, (match) => match.status),
      anomaliesByType: countBy(actualAnomalies, (anomaly) => anomaly.type),
      movementStatusBySource: {
        bank: countBy(actualMovements.filter((m) => m.source === "bank"), (m) => m.movementStatus ?? "missing"),
        ledger: countBy(actualMovements.filter((m) => m.source === "ledger"), (m) => m.movementStatus ?? "missing"),
      },
      rowErrorsByCode: countBy(actualRowErrors, (error) => error.code),
      validationErrorRows: imports.bank.rejectedRows + imports.ledger.rejectedRows,
    },
    "counts",
  ).toEqual(manifest.counts);

  // Per-currency summary figures derived from the manifest movements.
  const currencies = [...new Set(manifest.movements.map((m) => m.signedAmount.currency))].sort(compareText);
  expect(Object.keys(result.summaryByCurrency).sort(compareText), "summary currencies").toEqual(currencies);
  for (const currency of currencies) {
    const summary = result.summaryByCurrency[currency];
    if (summary === undefined) throw new Error(`no summary for ${currency}`);
    const of = (source: DemoSource) => manifest.movements.filter((m) => m.source === source && m.signedAmount.currency === currency);
    const total = (list: readonly { signedAmount: DemoMoney }[]) =>
      list.reduce((sum, m) => sum + absolute(BigInt(m.signedAmount.minorUnits)), 0n).toString();
    const byStatus = (source: DemoSource) =>
      Object.fromEntries(
        (["Auto_Reconciled", "Manually_Reconciled", "Pending_Review", "Unmatched"] as const).map((status) => {
          const list = of(source).filter((m) => m.movementStatus === status);
          return [status, { count: list.length, total: total(list) }];
        }),
      );
    const bank = of("bank");
    const reconciled = bank.filter((m) => m.movementStatus === "Auto_Reconciled");
    const pending = bank.filter((m) => m.movementStatus !== "Auto_Reconciled");
    const statusTotals = (totals: typeof summary.bankByStatus) =>
      Object.fromEntries(
        Object.entries(totals).map(([status, value]) => [status, { count: value.count, total: value.total.minorUnits.toString() }]),
      );
    expect(
      {
        bankCount: summary.bankCount,
        bankTotal: summary.bankTotal.minorUnits.toString(),
        ledgerCount: summary.ledgerCount,
        ledgerTotal: summary.ledgerTotal.minorUnits.toString(),
        reconciledAmount: summary.reconciledAmount.minorUnits.toString(),
        pendingAmount: summary.pendingAmount.minorUnits.toString(),
        bankByStatus: statusTotals(summary.bankByStatus),
        ledgerByStatus: statusTotals(summary.ledgerByStatus),
      },
      `${currency} summary`,
    ).toEqual({
      bankCount: bank.length,
      bankTotal: total(bank),
      ledgerCount: of("ledger").length,
      ledgerTotal: total(of("ledger")),
      reconciledAmount: total(reconciled),
      pendingAmount: total(pending),
      bankByStatus: byStatus("bank"),
      ledgerByStatus: byStatus("ledger"),
    });
  }
}

describe("Demo_Generator reproducibility (Requirement 12.1)", () => {
  it("returns byte-identical files for the same seed", () => {
    const first = generateDemo(DEFAULT_SEED);
    const second = generateDemo(DEFAULT_SEED);
    expect(utf8(second.bankCsv).equals(utf8(first.bankCsv))).toBe(true);
    expect(utf8(second.ledgerCsv).equals(utf8(first.ledgerCsv))).toBe(true);
    expect(utf8(second.manifestJson).equals(utf8(first.manifestJson))).toBe(true);
    expect(first.manifest.generator.seed).toBe(DEFAULT_SEED);
  });

  it("matches the committed fixtures and web samples byte for byte (run `npm run demo:gen` when stale)", () => {
    const generated = generateDemo(DEFAULT_SEED);
    const expected: readonly (readonly [string, string])[] = [
      [`fixtures/demo/${BANK_FILE_NAME}`, generated.bankCsv],
      [`fixtures/demo/${LEDGER_FILE_NAME}`, generated.ledgerCsv],
      [`fixtures/demo/${MANIFEST_FILE_NAME}`, generated.manifestJson],
      [`apps/web/public/samples/${BANK_FILE_NAME}`, generated.bankCsv],
      [`apps/web/public/samples/${LEDGER_FILE_NAME}`, generated.ledgerCsv],
    ];
    for (const [path, text] of expected) {
      expect(readRepoBytes(path).equals(utf8(text)), `${path} differs from the generator output`).toBe(true);
    }
  });

  it("writes UTF-8 without byte order mark and LF records without a trailing line break", () => {
    const { bankCsv, ledgerCsv, manifestJson } = generateDemo(DEFAULT_SEED);
    for (const text of [bankCsv, ledgerCsv, manifestJson]) {
      expect(text.startsWith("\uFEFF")).toBe(false);
      expect(text.includes("\r")).toBe(false);
    }
    expect(bankCsv.endsWith("\n")).toBe(false);
    expect(ledgerCsv.endsWith("\n")).toBe(false);
    expect(manifestJson.endsWith("}\n")).toBe(true);
  });

  it("yields different data for a different seed", () => {
    const base = generateDemo(DEFAULT_SEED);
    const other = generateDemo(DEFAULT_SEED + 1);
    expect(other.bankCsv).not.toBe(base.bankCsv);
    expect(other.ledgerCsv).not.toBe(base.ledgerCsv);
    expect(other.manifest.generator.seed).toBe(DEFAULT_SEED + 1);
  });
});

describe("Demo_Generator Rule_Config assumptions", () => {
  it("equal DEFAULT_RULE_CONFIG (fee keywords, date tolerance, R3 auto-accept, COP limits)", () => {
    expect([...RULE_CONFIG_ASSUMPTIONS.feeKeywords]).toEqual([...DEFAULT_RULE_CONFIG.feeKeywords]);
    expect(RULE_CONFIG_ASSUMPTIONS.dateToleranceDays).toBe(DEFAULT_RULE_CONFIG.dateToleranceDays);
    expect(RULE_CONFIG_ASSUMPTIONS.r3AutoAccept).toBe(DEFAULT_RULE_CONFIG.r3AutoAccept);
    for (const [currency, limit] of Object.entries(RULE_CONFIG_ASSUMPTIONS.amountDifferenceLimit)) {
      expect(amountDifferenceLimitOf(DEFAULT_RULE_CONFIG, currency), `Amount_Difference_Limit ${currency}`).toBe(limit);
    }
    for (const [currency, limit] of Object.entries(RULE_CONFIG_ASSUMPTIONS.feeMaxAmount)) {
      expect(feeMaxAmountOf(DEFAULT_RULE_CONFIG, currency), `Fee_Max_Amount ${currency}`).toBe(limit);
    }
  });
});

describe("Expected_Results_Manifest conformance (Requirement 12.4)", () => {
  it("committed fixtures: default profiles + DEFAULT_RULE_CONFIG equal the manifest", () => {
    const { manifest } = generateDemo(DEFAULT_SEED);
    const bytes = {
      bank: readRepoBytes(`fixtures/demo/${FILE_NAMES.bank}`),
      ledger: readRepoBytes(`fixtures/demo/${FILE_NAMES.ledger}`),
    };
    expectConformance(runPipeline(bytes, manifest), manifest);
  });

  it.each([1, 42, 4294967295])("seed %i: generated files equal their manifest", (seed) => {
    const { bankCsv, ledgerCsv, manifest } = generateDemo(seed);
    expectConformance(runPipeline({ bank: utf8(bankCsv), ledger: utf8(ledgerCsv) }, manifest), manifest);
  });
});
