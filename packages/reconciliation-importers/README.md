# @fiscalbridge/reconciliation-importers

CSV import and export of FiscalBridge AI. It turns the bytes of a bank or ledger CSV and an explicit Import_Profile into contract-validated movements with content-derived Movement_IDs, plus one Row_Error per rejected row. It also proposes a profile from a header row and writes the run export CSV.

> Demo with synthetic data. Not production financial software.

Depends only on `@fiscalbridge/financial-contracts`. No Node.js built-in module, no Next.js, React, database driver, ORM or LLM SDK. Input is a `Uint8Array`, so the package does no file or network I/O.

## Public API

The only entry point is the package root. Deep imports are not supported.

| Group | Exports | Purpose |
|---|---|---|
| Import | `importCsv(bytes, profile, accountScopeId, options?)`, `ImportCsvOptions`, `FileErrorCode`, `duplicateRowWarnings` | Full pipeline: decode, parse, map, normalize, validate. Returns `Result<ImportResult, FileErrorCode>`. |
| Decoding and parsing | `decodeUtf8`, `MAX_FILE_BYTES`, `parseCsv`, `readCsv(bytes, delimiter)`, `headerKey`, `MAX_DATA_ROWS`, `CsvRow`, `ParsedCsv` | UTF-8 with or without BOM; RFC 4180 quoting; bounded size and row count. |
| Formats | `parseAmount`, `MAX_AMOUNT_TEXT_LENGTH`, `MAX_INTEGER_DIGITS`, `parseDate`, `checkFormatProfile` | Amount text to bigint minor units (decimal and thousands separators from the Format_Profile, no `number`); real calendar dates only. |
| Profiles | `defaultBankProfile(mapping)`, `defaultLedgerProfile(mapping)`, `defaultProfile`, `proposeProfileAndMapping(headerFields, source)`, `proposeColumnMapping`, `COLUMN_SYNONYMS`, `CANONICAL_FIELDS`, `checkImportProfile`, `checkColumnMapping`, `checkSignConvention`, `profileFingerprint`, `DEFAULT_*` | Explicit Import_Profiles; a proposal is only a suggestion the user confirms. The fingerprint is part of the idempotent re-import key. |
| Normalization | `normalizeRows`, `normalizeMovement`, `normalizeReference`, `toMovementId` | Normalized_Reference (NFKD, marks removed, uppercase, A–Z 0–9) and the SHA-256 Movement_ID from content and row position. |
| Export | `exportCsv(run, result, options?)`, `EXPORT_COLUMNS`, `EXPORT_AMOUNT_COLUMNS`, `EXPORT_REIMPORT_MAPPING`, `neutralizeTextCell` | Run export with exact amounts as decimal strings; text cells starting with `=`, `+`, `-`, `@`, tab or carriage return are neutralized against formula injection. |
| Package | `PACKAGE_NAME` | `"@fiscalbridge/reconciliation-importers"`. |

## Rules it guarantees

- Every data row becomes either an accepted movement or a Row_Error with a stable code: accepted + rejected = total rows. Nothing is dropped silently.
- Identical-looking rows are all kept, each with its own Movement_ID, and flagged with a `DUPLICATE_ROW` warning.
- Zero amounts follow the explicit policy: `reject` (default, Row_Error `AMOUNT_ZERO`) or `accept-for-review` (kept and flagged, never Auto_Reconciled).
- Limits: 2 MB per file, 5,000 data rows, 40 characters of amount text. Exceeding one returns an error code; parsers never throw on input.
- Original_Amount_Text, Original_Reference and Original_Values are kept next to the normalized values.

## Usage

Excerpt of `examples/src/import-row-errors.ts` (runnable with `npm run examples:run`):

```ts
import { defaultBankProfile, importCsv } from "@fiscalbridge/reconciliation-importers";

const csv = [
  "Date,Transaction ID,Description,Reference,Amount,Currency",
  "2026-03-02,DEMO-TX-100001,Demo transfer,DEMO-REF-1,1500.00,COP",
  "2026-02-30,DEMO-TX-100002,Impossible calendar day,DEMO-REF-2,10.00,COP",
  "2026-03-04,DEMO-TX-100003,Zero amount row,DEMO-REF-3,0.00,COP",
].join("\n");
const profile = defaultBankProfile({
  date: "Date", amount: "Amount", currency: "Currency",
  reference: "Reference", description: "Description", externalId: "Transaction ID",
});
const imported = importCsv(new TextEncoder().encode(csv), profile, "DEMO-ACC-001");
if (imported.ok) {
  // totalRows 3, acceptedRows 1, rejectedRows 2: the impossible date and the zero amount are Row_Errors.
  for (const rowError of imported.value.rowErrors) console.log(rowError.rowNumber, rowError.code);
}
```

## License

Apache License 2.0. See the repository `LICENSE` file.
