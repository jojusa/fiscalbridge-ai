// Reconciles the synthetic demo files with the default Rule_Config, then checks the import counts
// and the match counts against the Expected_Results_Manifest in fixtures/demo.
import { readFileSync } from "node:fs";
import type { Result } from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, reconcile } from "@fiscalbridge/reconciliation-core";
import { defaultBankProfile, defaultLedgerProfile, importCsv } from "@fiscalbridge/reconciliation-importers";

const DEMO_DIRECTORY = new URL("../../fixtures/demo/", import.meta.url);
const ACCOUNT_SCOPE = "DEMO-ACC-001";

interface SourceCounts {
  readonly totalRows: number;
  readonly acceptedRows: number;
  readonly rejectedRows: number;
}

interface ExpectedResults {
  readonly files: { readonly bank: SourceCounts; readonly ledger: SourceCounts };
  readonly counts: {
    readonly matchesByRule: Readonly<Record<string, number>>;
    readonly matchesByStatus: Readonly<Record<string, number>>;
  };
}

function expectOk<T, E extends string>(result: Result<T, E>, label: string): T {
  if (!result.ok) {
    throw new Error(`${label} failed: ${result.error}`);
  }
  return result.value;
}

function readDemoFile(name: string): Uint8Array {
  return readFileSync(new URL(name, DEMO_DIRECTORY));
}

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

function describeCounts(counts: Readonly<Record<string, number>>): string {
  return Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(", ");
}

function assertSameCounts(label: string, actual: Readonly<Record<string, number>>, expected: Readonly<Record<string, number>>): void {
  for (const key of [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()) {
    const got = actual[key] ?? 0;
    const want = expected[key] ?? 0;
    if (got !== want) {
      throw new Error(`${label} ${key}: expected ${String(want)}, got ${String(got)}`);
    }
  }
}

function assertImportCounts(label: string, imported: SourceCounts, want: SourceCounts): void {
  for (const key of ["totalRows", "acceptedRows", "rejectedRows"] as const) {
    if (imported[key] !== want[key]) {
      throw new Error(`${label} ${key}: expected ${String(want[key])}, got ${String(imported[key])}`);
    }
  }
}

const expected = JSON.parse(readFileSync(new URL("expected-results-manifest.json", DEMO_DIRECTORY), "utf8")) as ExpectedResults;

const bank = expectOk(
  importCsv(
    readDemoFile("bank.csv"),
    defaultBankProfile({
      date: "Date",
      amount: "Amount",
      currency: "Currency",
      reference: "Reference",
      description: "Description",
      externalId: "Transaction ID",
    }),
    ACCOUNT_SCOPE,
  ),
  "bank import",
);
const ledger = expectOk(
  importCsv(
    readDemoFile("ledger.csv"),
    defaultLedgerProfile({
      date: "Posting Date",
      debit: "Debit",
      credit: "Credit",
      currency: "Currency",
      reference: "Document Number",
      description: "Concept",
      externalId: "ID",
    }),
    ACCOUNT_SCOPE,
  ),
  "ledger import",
);
assertImportCounts("bank", bank, expected.files.bank);
assertImportCounts("ledger", ledger, expected.files.ledger);

const result = expectOk(reconcile(bank.movements, ledger.movements, DEFAULT_RULE_CONFIG), "reconcile");
const matchesByRule = countBy(result.matches.map((match) => match.ruleId));
const matchesByStatus = countBy(result.matches.map((match) => match.status));
assertSameCounts("matches by rule", matchesByRule, expected.counts.matchesByRule);
assertSameCounts("matches by status", matchesByStatus, expected.counts.matchesByStatus);

console.log(`bank rows ${String(bank.totalRows)} (accepted ${String(bank.acceptedRows)}, rejected ${String(bank.rejectedRows)})`);
console.log(`ledger rows ${String(ledger.totalRows)} (accepted ${String(ledger.acceptedRows)}, rejected ${String(ledger.rejectedRows)})`);
console.log(`matches ${String(result.matches.length)}: ${describeCounts(matchesByRule)}`);
console.log(`match status: ${describeCounts(matchesByStatus)}`);
console.log("counts match the Expected_Results_Manifest");
