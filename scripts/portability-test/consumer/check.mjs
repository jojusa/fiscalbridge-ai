#!/usr/bin/env node
// Portability consumer (Requirement 2.2). run.mjs copies this file into an isolated
// directory whose node_modules holds only the packed financial-contracts and
// reconciliation-core tarballs and their registry dependencies, then runs it with Node 24.
//
// It imports both packages by name (public entry only), reconciles a fixture whose
// amounts exceed 2^53 Minor_Units and asserts the expected Reconciliation_Result.
// Exit code 0 on success, 1 on any mismatch.

import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  BankMovementSchema,
  LedgerMovementSchema,
  ReconciliationResultSchema,
  add,
  formatMinorUnits,
  parseContractJson,
  serializeContract,
  validate,
} from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, ENGINE_VERSION, reconcile } from "@fiscalbridge/reconciliation-core";

const TWO_POW_53 = 2n ** 53n;
const here = import.meta.dirname;
const failures = [];
let checks = 0;

function check(name, condition, detail) {
  checks += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.error(`  FAIL ${name}${detail === undefined ? "" : `: ${detail}`}`);
  }
}

function equal(name, actual, expected) {
  check(name, isDeepStrictEqual(actual, expected), `expected ${show(expected)}, got ${show(actual)}`);
}

function show(value) {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? `${v.toString()}n` : v));
}

// 1. Both packages resolve from this directory's own node_modules (no workspace fallback).
const ownModules = join(here, "node_modules") + sep;
for (const name of ["@fiscalbridge/financial-contracts", "@fiscalbridge/reconciliation-core"]) {
  const resolved = fileURLToPath(import.meta.resolve(name));
  check(
    `${name} resolves inside the isolated node_modules`,
    resolved.startsWith(ownModules),
    `resolved to ${resolved}`,
  );
  check(`${name} resolves to its built dist entry`, relative(ownModules, resolved).split(sep).includes("dist"));
}

// 2. Fixture movements pass the contract validators; minor units decode to bigint.
const fixture = JSON.parse(readFileSync(join(here, "fixture.json"), "utf8"));
const decode = (schema, list, side) =>
  list.map((raw, index) => {
    const parsed = validate(schema, raw);
    if (!parsed.ok) {
      check(`${side}[${String(index)}] passes contract validation`, false, show(parsed.issues));
      return undefined;
    }
    return parsed.value;
  });
const bank = decode(BankMovementSchema, fixture.bank, "bank");
const ledger = decode(LedgerMovementSchema, fixture.ledger, "ledger");
if (bank.includes(undefined) || ledger.includes(undefined)) {
  finish();
}
check("fixture movements pass contract validation", true);
check(
  "every fixture amount is a bigint above 2^53 Minor_Units",
  [...bank, ...ledger].every((m) => typeof m.signedAmount.minorUnits === "bigint" && (m.signedAmount.minorUnits < 0n ? -m.signedAmount.minorUnits : m.signedAmount.minorUnits) > TWO_POW_53),
);

// 3. Exact Money arithmetic above 2^53.
const sum = add(bank[0].signedAmount, ledger[0].signedAmount);
equal("Money add is exact above 2^53", sum.ok ? sum.value.minorUnits : sum, 24691357802469134n);
equal("formatMinorUnits is exact above 2^53", formatMinorUnits(bank[0].signedAmount.minorUnits, 2), "123456789012345.67");

// 4. Reconcile with the default Rule_Config.
const outcome = reconcile(bank, ledger, DEFAULT_RULE_CONFIG);
check("reconcile returns ok", outcome.ok, outcome.ok ? undefined : outcome.error);
if (!outcome.ok) finish();
const result = outcome.value;
const expected = fixture.expected;

equal("engineVersion", result.engineVersion, ENGINE_VERSION);
equal("ruleConfigVersion", result.ruleConfigVersion, DEFAULT_RULE_CONFIG.version);

const actualMatches = result.matches
  .map((m) => ({
    ruleId: m.ruleId,
    status: m.status,
    confidenceLevel: m.confidenceLevel,
    bankMovementId: m.bankMovementId,
    ledgerMovementId: m.ledgerMovementId,
    amountDifferenceMinorUnits: m.evidence.amountDifference?.minorUnits.toString(),
    dateDifferenceDays: m.evidence.dateDifferenceDays,
  }))
  .sort((a, b) => a.bankMovementId.localeCompare(b.bankMovementId));
equal("matches (rule, status, confidence, movements, evidence)", actualMatches, expected.matches);
equal("anomaly count", result.anomalies.length, expected.anomalyCount);
equal("movementStatus", { ...result.movementStatus }, expected.movementStatus);

const cop = result.summaryByCurrency.COP;
check("summary for COP exists", cop !== undefined);
if (cop !== undefined) {
  equal(
    "COP summary (counts, exact totals, rate)",
    {
      bankCount: cop.bankCount,
      ledgerCount: cop.ledgerCount,
      bankTotalMinorUnits: cop.bankTotal.minorUnits.toString(),
      ledgerTotalMinorUnits: cop.ledgerTotal.minorUnits.toString(),
      reconciledAmountMinorUnits: cop.reconciledAmount.minorUnits.toString(),
      pendingAmountMinorUnits: cop.pendingAmount.minorUnits.toString(),
      reconciliationRate: cop.reconciliationRate,
    },
    expected.summaryCOP,
  );
  check("COP totals are bigint", typeof cop.bankTotal.minorUnits === "bigint" && typeof cop.reconciledAmount.minorUnits === "bigint");
}

// 5. Contract serialization keeps Minor_Units as exact base-10 strings and round-trips.
const json = serializeContract(ReconciliationResultSchema, result);
check("result serializes with the contract codec", json.ok, json.ok ? undefined : show(json.issues));
if (json.ok) {
  check('JSON carries "minorUnits":"12345678901234567" as a string', json.value.includes('"minorUnits":"12345678901234567"'));
  check('JSON carries "minorUnits":"21352878155975560" as a string', json.value.includes('"minorUnits":"21352878155975560"'));
  check("JSON has no minor units as JSON numbers", !/"minorUnits":-?\d/.test(json.value));
  const parsed = parseContractJson(ReconciliationResultSchema, json.value);
  check("serialized result parses and validates", parsed.ok, parsed.ok ? undefined : show(parsed.issues));
  if (parsed.ok) check("JSON round-trip is deep-equal", isDeepStrictEqual(parsed.value, result));
}

finish();

function finish() {
  if (failures.length > 0) {
    console.error(`portability consumer: FAIL (${String(failures.length)} of ${String(checks)} checks failed)`);
    process.exit(1);
  }
  console.log(`portability consumer: PASS (${String(checks)} checks, node ${process.version})`);
  process.exit(0);
}
