# @fiscalbridge/financial-contracts

Versioned data contracts of FiscalBridge AI: Zod v4 schemas, exact bigint Money, the Currency_Table, contract validation and serialization, and the SHA-256 hashing helpers. Every other package depends on it; it depends on nothing in the workspace.

> Demo with synthetic data. Not production financial software.

Runtime dependencies: `zod` and `@noble/hashes` (for `sha256`). No Node.js built-in module, no Next.js, React, database driver, ORM or LLM SDK. The source references no `fetch`, `process.env`, `Date.now`, zero-argument `new Date()` or `Math.random` (checked by `npm run dep:check` and `npm run portability`).

## Public API

The only entry point is the package root (`"exports": { ".": "./dist/index.js" }`). Deep imports are not supported. Types are inferred from the schemas (`z.infer`), so the schemas are the single source of truth.

| Group | Exports | Purpose |
|---|---|---|
| Result | `ok`, `err`, `Result`, `Ok`, `Err` | Errors are values with stable string codes; expected conditions never throw. |
| Currency_Table | `DEFAULT_CURRENCY_TABLE`, `DEFAULT_CURRENCY_SCALES`, `createCurrencyTable`, `SCALES`, `isScale`, `CURRENCY_CODE_PATTERN`, `isCurrencyCodeFormat` | Currency_Code → Scale, fixed per process. Default: COP 2, USD 2, EUR 2, JPY 0, KWD 3. |
| Money | `moneyOf`, `add`, `sub`, `neg`, `abs`, `cmp`, `isZero`, `sameCurrency`, `parseDecimalString`, `formatMinorUnits`, `formatMoney`, `MAX_DECIMAL_STRING_LENGTH` | `{ minorUnits: bigint; currency; scale }`. Arithmetic and comparison only within one Currency_Code and Scale, else `CURRENCY_MISMATCH`. Decimal strings are parsed without `number`. |
| Primitives | `MoneySchema`, `MoneyCodec`, `MinorUnitsCodec`, `NonNegativeMinorUnitsCodec`, `CalendarDateSchema`, `UtcTimestampSchema`, `MovementIdSchema`, `MatchIdSchema`, `AnomalyIdSchema`, `RunIdSchema`, `IdempotencyKeySchema`, `Sha256HexSchema`, `CONTRACT_VERSION`, … | Bigint ↔ base-10 string codecs (`z.codec`); a JSON number in a minor-units field fails with `MINOR_UNITS_NOT_STRING`. |
| Enumerations | `MATCH_STATUSES`, `MOVEMENT_STATUSES`, `ANOMALY_TYPES`, `MATCH_RULE_IDS`, `ROW_ERROR_CODES`, `FALLBACK_REASON_CODES`, `REVIEW_ACTIONS`, `ZERO_AMOUNT_POLICIES`, … and their schemas | Closed vocabularies shared by every layer. |
| Movements and imports | `BankMovementSchema`, `LedgerMovementSchema`, `ImportProfileSchema`, `ColumnMappingSchema`, `FormatProfileSchema`, `SignConventionSchema`, `ImportResultSchema`, `RowErrorSchema`, `ImportWarningSchema` | Normalized movements keep Original_Amount_Text, Original_Reference and Original_Values. |
| Engine I/O | `RuleConfigSchema`, `ReconciliationResultSchema`, `MatchSchema`, `AnomalySchema`, `EvidenceSchema`, `CurrencySummarySchema` | Input and output of `reconciliation-core`. |
| Runs and decisions | `ReconciliationRunSchema`, `ManualDecisionSchema`, `ReasonSchema`, `RunExportSchema`, `MAX_REASON_LENGTH` | State of a Reconciliation_Run and the human decisions on it. |
| Explanations and LLM | `ExplanationSchema`, `VerifiedFactSchema`, `HypothesisSchema`, `LlmRequestSchema`, `LlmResponseSchema`, `LlmUsageSchema`, `PromptVersionSchema`, `MAX_LLM_*` | Read-only annotations and the provider-neutral LLM port payloads. |
| Records | `SessionRecordSchema`, `DemoSessionIdSchema`, `AuditRecordSchema`, `AUDIT_ACTIONS`, `IdempotencyRecordSchema`, `ImportRecordSchema`, `ExplanationRecordSchema`, `OutcomeCodeSchema`, … | Persistence-port payloads. |
| Validation | `validate`, `serializeContract`, `encodeContract`, `parseContractJson`, `ValidationIssue`, `ValidationResult` | Schema checks that return issues with codes and paths; JSON with bigint as strings. |
| Hashing | `sha256Hex`, `hashParts`, `canonicalJson`, `canonicalHash`, `evidenceHash`, `MAX_CANONICAL_DEPTH` | `sha256` from `@noble/hashes` over canonical JSON (sorted keys). Used for Movement_ID, file hash, profile fingerprint, Match/Anomaly IDs, Evidence_Hash and session ID hash. |
| Package | `PACKAGE_NAME` | `"@fiscalbridge/financial-contracts"`. |

## Usage

Excerpt of `examples/src/exact-money.ts` (runnable with `npm run examples:run`):

```ts
import { DEFAULT_CURRENCY_TABLE, add, formatMoney, moneyOf, parseDecimalString } from "@fiscalbridge/financial-contracts";

const table = DEFAULT_CURRENCY_TABLE;
const scale = table.scaleOf("COP");                                  // { ok: true, value: 2 }
// 90071992547409.93 COP = 9007199254740993 minor units, one more than 2^53.
const minorUnits = parseDecimalString("90071992547409.93", 2);        // { ok: true, value: 9007199254740993n }
if (minorUnits.ok) {
  const amount = moneyOf(table, minorUnits.value, "COP");             // Result<Money, ...>
  const usd = moneyOf(table, 1n, "USD");
  if (amount.ok && usd.ok) {
    console.log(formatMoney(amount.value));                           // exact decimal string
    console.log(add(amount.value, usd.value));                        // { ok: false, error: "CURRENCY_MISMATCH" }
  }
}
```

Signatures: `moneyOf(table, minorUnits, currency)`, `add(a, b)`, `sub(a, b)` and `cmp(a, b)` return `Result`; `parseDecimalString(text, scale)` returns `Result<bigint, DecimalParseErrorCode>`; `formatMinorUnits(minorUnits, scale)` and `formatMoney(money)` return strings.

## Portability

The package runs unchanged in Node.js 24 and in any ES2022 runtime with `BigInt` and `TextEncoder`. `npm run portability` packs it, installs the tarball into an empty project and imports it with no workspace links.

## License

Apache License 2.0. See the repository `LICENSE` file.
