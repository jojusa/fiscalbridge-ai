#!/usr/bin/env node
// Demo_Generator CLI (Requirements 12.1, 12.2, 12.3, 12.6, 12.7). Run by `npm run demo:gen`.
//
// Writes, for a seed (default 20261204):
//   fixtures/demo/bank.csv                       bank statement, Signed_Column
//   fixtures/demo/ledger.csv                     ledger, Debit_Credit_Columns
//   fixtures/demo/expected-results-manifest.json expected Row_Errors, Matches,
//                                                Movement_Status values and Anomaly_Types
// and copies both CSVs to apps/web/public/samples/ for download on the import
// screens. The same seed always produces byte-identical files; see
// demo-data.mjs for the scenario, the isolation rules and the byte format.
// Synthetic data only: fictitious names, DEMO- account and tax identifiers.
//
// Usage: node scripts/demo-generator/generate.mjs [--seed <0..4294967295>] [--out <dir>] [--samples <dir>|none]
//   --out      output directory for the three files (default fixtures/demo)
//   --samples  directory receiving copies of the CSVs (default apps/web/public/samples;
//              `none` skips the copy)
// Relative paths resolve against the repository root. Exit codes: 0 written, 1 error.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BANK_FILE_NAME, DEFAULT_SEED, LEDGER_FILE_NAME, MANIFEST_FILE_NAME, generateDemo } from "./demo-data.mjs";
import { MAX_SEED } from "./prng.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_OUT = "fixtures/demo";
const DEFAULT_SAMPLES = "apps/web/public/samples";

function optionValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function parseSeed(text) {
  if (text === undefined) return DEFAULT_SEED;
  if (!/^\d{1,10}$/.test(text)) throw new Error(`--seed must be an integer from 0 to ${String(MAX_SEED)}`);
  const seed = Number.parseInt(text, 10);
  if (seed > MAX_SEED) throw new Error(`--seed must be an integer from 0 to ${String(MAX_SEED)}`);
  return seed;
}

function toPosix(path) {
  return path.split(sep).join("/");
}

function writeUtf8(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { encoding: "utf8" });
}

function main(argv) {
  const seed = parseSeed(optionValue(argv, "--seed"));
  const outDir = resolve(REPO_ROOT, optionValue(argv, "--out") ?? DEFAULT_OUT);
  const samplesOption = optionValue(argv, "--samples") ?? DEFAULT_SAMPLES;
  const samplesDir = samplesOption === "none" ? undefined : resolve(REPO_ROOT, samplesOption);

  const { bankCsv, ledgerCsv, manifestJson, manifest } = generateDemo(seed);

  const written = [];
  const write = (dir, name, text) => {
    const path = join(dir, name);
    writeUtf8(path, text);
    written.push(`${toPosix(relative(REPO_ROOT, path))} (${String(Buffer.byteLength(text, "utf8"))} bytes)`);
  };
  write(outDir, BANK_FILE_NAME, bankCsv);
  write(outDir, LEDGER_FILE_NAME, ledgerCsv);
  write(outDir, MANIFEST_FILE_NAME, manifestJson);
  if (samplesDir !== undefined) {
    write(samplesDir, BANK_FILE_NAME, bankCsv);
    write(samplesDir, LEDGER_FILE_NAME, ledgerCsv);
  }

  const { files, counts } = manifest;
  console.log(`demo-generator: seed ${String(seed)}`);
  for (const line of written) console.log(`  wrote ${line}`);
  console.log(`  bank rows ${String(files.bank.totalRows)} (accepted ${String(files.bank.acceptedRows)}, rejected ${String(files.bank.rejectedRows)})`);
  console.log(`  ledger rows ${String(files.ledger.totalRows)} (accepted ${String(files.ledger.acceptedRows)}, rejected ${String(files.ledger.rejectedRows)})`);
  console.log(`  matches by rule ${JSON.stringify(counts.matchesByRule)}`);
  console.log(`  anomalies by type ${JSON.stringify(counts.anomaliesByType)}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
