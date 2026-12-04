// Public entry point of @fiscalbridge/reconciliation-importers.
// Single documented surface (Requirement 1.7).
export const PACKAGE_NAME = "@fiscalbridge/reconciliation-importers";

export {
  EXPORT_AMOUNT_COLUMNS,
  EXPORT_COLUMNS,
  EXPORT_REIMPORT_MAPPING,
  exportCsv,
  neutralizeTextCell,
  type ExportableRun,
  type ExportColumn,
  type ExportCsvOptions,
} from "./export.js";

export { duplicateRowWarnings, importCsv, type FileErrorCode, type ImportCsvOptions } from "./import.js";

export { MAX_FILE_BYTES, decodeUtf8, type DecodeErrorCode } from "./csv/decode.js";

export {
  MAX_DATA_ROWS,
  headerKey,
  parseCsv,
  readCsv,
  type CsvDelimiter,
  type CsvParseErrorCode,
  type CsvReadErrorCode,
  type CsvRow,
  type ParsedCsv,
} from "./csv/parse.js";

export {
  MAX_AMOUNT_TEXT_LENGTH,
  MAX_INTEGER_DIGITS,
  parseAmount,
  type AmountErrorCode,
  type AmountFormat,
  type ParsedAmount,
} from "./format/amount.js";

export { parseDate, type DateErrorCode, type DateFormat } from "./format/date.js";

export { checkFormatProfile, type FormatProfileErrorCode } from "./format/format-profile.js";

export {
  CANONICAL_FIELDS,
  COLUMN_SYNONYMS,
  DEFAULT_ACCOUNT_SCOPE_ID,
  DEFAULT_BANK_PROFILE_NAME,
  DEFAULT_FORMAT_PROFILE,
  DEFAULT_IMPORT_CURRENCY,
  DEFAULT_LEDGER_PROFILE_NAME,
  LAYOUT_AMOUNT_FIELDS,
  checkColumnMapping,
  checkImportProfile,
  checkSignConvention,
  defaultBankProfile,
  defaultLedgerProfile,
  defaultProfile,
  fieldsUsedBy,
  profileFingerprint,
  proposeColumnMapping,
  proposeProfileAndMapping,
  type CanonicalField,
  type ColumnMappingErrorCode,
  type ImportProfileErrorCode,
  type SignConventionErrorCode,
} from "./profile.js";

export {
  normalizeMovement,
  normalizeReference,
  normalizeRows,
  toMovementId,
  type NormalizeContext,
  type NormalizedRows,
  type NormalizeErrorCode,
} from "./normalize.js";
