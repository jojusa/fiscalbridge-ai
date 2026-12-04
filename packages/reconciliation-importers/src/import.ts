import {
  AccountScopeIdSchema,
  CONTRACT_VERSION,
  encodeContract,
  err,
  ImportResultSchema,
  ok,
  sha256Hex,
  validate,
  type CurrencyTable,
  type ImportProfile,
  type ImportResult,
  type ImportWarning,
  type Movement,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { MAX_FILE_BYTES } from "./csv/decode.js";
import { readCsv, type CsvReadErrorCode } from "./csv/parse.js";
import { normalizeRows, type NormalizeErrorCode } from "./normalize.js";
import { checkImportProfile, type ImportProfileErrorCode } from "./profile.js";

/**
 * `importCsv` orchestration (Requirements 5.1–5.22, 3.6; design §3.4;
 * financial invariants 4 and 6).
 *
 * Pipeline, stopping at the first failure so identical input always yields
 * the same code:
 *
 * 1. Size guard: more than `MAX_FILE_BYTES` bytes → `FILE_TOO_LARGE`. Nothing
 *    else (not even the hash) runs on an oversized input.
 * 2. Import_Profile check at the trust boundary (`checkImportProfile`, without
 *    the header): `UNSUPPORTED_CONTRACT_VERSION`, `FORMAT_PROFILE_INVALID`,
 *    `IMPORT_PROFILE_INVALID` or `MAPPING_INCOMPLETE` (structural part). The
 *    profile must be valid before the file can be read, because the
 *    delimiter comes from it.
 * 3. Account_Scope_ID check against the contract → `ACCOUNT_SCOPE_ID_INVALID`.
 * 4. File content hash: lowercase hex SHA-256 of the raw bytes, before the
 *    byte order mark is removed, so it identifies the uploaded file exactly.
 * 5. Decode and parse (`readCsv`): `INVALID_ENCODING`, `CSV_MALFORMED`,
 *    `HEADER_INVALID`, `TOO_MANY_ROWS`, `EMPTY_FILE`.
 * 6. Rows (`normalizeRows`): Column_Mapping against the header
 *    (`MAPPING_INCOMPLETE`, `IMPORT_PROFILE_INVALID` for a header used twice),
 *    then one accepted movement or a rejected row with Row_Errors per data row.
 * 7. `DUPLICATE_ROW` warnings (Requirement 5.10, see `duplicateRowWarnings`).
 * 8. Output validation (Requirement 3.6): the Import_Result is encoded to its
 *    JSON form and validated again with `ImportResultSchema`, which also checks
 *    `totalRows = acceptedRows + rejectedRows` and `acceptedRows = movements`
 *    (Requirement 5.12). A failure is `IMPORT_RESULT_INVALID`. The returned
 *    value is the validated copy.
 *
 * ## Row counts
 *
 * `totalRows` counts data rows: every non-blank record after the header.
 * Blank records (a single empty or whitespace-only unquoted field) hold no
 * data and are not counted, as decided for the parser (task 4.1). Every other
 * record, including `,,,`, `""` and rows with a wrong field count, is a data
 * row and ends up either as an accepted movement or as a rejected row with at
 * least one Row_Error (financial invariant 4: nothing is dropped silently).
 *
 * ## Zero amounts (financial invariant 6)
 *
 * Controlled by `profile.zeroAmountPolicy`: `reject` (default) yields an
 * `AMOUNT_ZERO` Row_Error; `accept-for-review` keeps the row as a movement with
 * the `AMOUNT_ZERO` review flag. Either way the row is counted in `totalRows`.
 *
 * ## Robustness (Requirement 5.14)
 *
 * Every step above returns error values. As a last line of defence the whole
 * pipeline runs inside `try`/`catch`, and an unexpected exception (a defect,
 * not an input condition) becomes `IMPORT_INTERNAL_ERROR` instead of escaping.
 * No input detail is put into the result. Tests assert that valid and invalid
 * inputs never reach that path.
 */

/** Options of one import. */
export interface ImportCsvOptions {
  /** Currency_Table of the process; defaults to `DEFAULT_CURRENCY_TABLE`. */
  readonly currencyTable?: CurrencyTable;
}

/** Whole-import error codes of `importCsv`. Row-level problems are Row_Errors inside the Import_Result. */
export type FileErrorCode =
  | CsvReadErrorCode
  | ImportProfileErrorCode
  | NormalizeErrorCode
  | "ACCOUNT_SCOPE_ID_INVALID"
  | "IMPORT_RESULT_INVALID"
  | "IMPORT_INTERNAL_ERROR";

/**
 * Signature of Requirement 5.10 and the engine's Potential_Duplicate (Requirement 6.7):
 * date, Signed_Amount (Currency_Code, Scale, Minor_Units) and the Normalized_Reference,
 * or the description when the Normalized_Reference is empty. The tag keeps a
 * reference apart from an equal description.
 */
function duplicateSignature(movement: Movement): string {
  const { date, signedAmount, normalizedReference, description } = movement;
  const discriminator = normalizedReference === "" ? ["description", description] : ["reference", normalizedReference];
  return JSON.stringify([date, signedAmount.currency, String(signedAmount.scale), signedAmount.minorUnits.toString(), ...discriminator]);
}

/**
 * `DUPLICATE_ROW` warnings (Requirement 5.10): one warning per group of two or
 * more accepted movements of one file sharing the duplicate signature, listing
 * their row numbers in ascending order. Warnings are ordered by their first
 * row number. Every movement stays accepted: identical-looking rows are
 * distinct legitimate transactions flagged for review (financial invariant 4).
 * One pass with a map; memory is linear in the number of movements.
 */
export function duplicateRowWarnings(movements: readonly Movement[]): ImportWarning[] {
  const groups = new Map<string, number[]>();
  for (const movement of movements) {
    const key = duplicateSignature(movement);
    const rows = groups.get(key);
    if (rows === undefined) groups.set(key, [movement.sourceRowNumber]);
    else rows.push(movement.sourceRowNumber);
  }
  const warnings: ImportWarning[] = [];
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    const rowNumbers = [...rows].sort((a, b) => a - b);
    warnings.push({
      code: "DUPLICATE_ROW",
      rowNumbers,
      message: `Rows ${rowNumbers.join(", ")} share date, amount, currency and reference (or description). All rows are kept for review.`,
    });
  }
  return warnings.sort((a, b) => (a.rowNumbers[0] ?? 0) - (b.rowNumbers[0] ?? 0));
}

function runImport(bytes: Uint8Array, profileInput: ImportProfile, accountScopeId: string, options: ImportCsvOptions): Result<ImportResult, FileErrorCode> {
  if (bytes.byteLength > MAX_FILE_BYTES) return err("FILE_TOO_LARGE");

  const checked = checkImportProfile(profileInput);
  if (!checked.ok) return checked;
  const profile = checked.value;

  if (!validate(AccountScopeIdSchema, accountScopeId).ok) return err("ACCOUNT_SCOPE_ID_INVALID");

  const fileContentHash = sha256Hex(bytes);

  const parsed = readCsv(bytes, profile.format.delimiter);
  if (!parsed.ok) return parsed;

  const context = options.currencyTable === undefined ? { fileContentHash, accountScopeId } : { fileContentHash, accountScopeId, currencyTable: options.currencyTable };
  const rows = normalizeRows(parsed.value, profile, context);
  if (!rows.ok) return rows;
  const { movements, rowErrors, rejectedRows } = rows.value;

  const result: ImportResult = {
    contractVersion: CONTRACT_VERSION,
    profile,
    accountScopeId,
    movements,
    rowErrors,
    warnings: duplicateRowWarnings(movements),
    totalRows: parsed.value.rows.length,
    acceptedRows: movements.length,
    rejectedRows,
    fileContentHash,
  };

  const encoded = encodeContract(ImportResultSchema, result);
  if (!encoded.ok) return err("IMPORT_RESULT_INVALID");
  const validated = validate(ImportResultSchema, encoded.value);
  if (!validated.ok) return err("IMPORT_RESULT_INVALID");
  return ok(validated.value);
}

/**
 * Imports a bank or ledger CSV held in memory with an explicit Import_Profile
 * (see module documentation for the pipeline and error precedence).
 *
 * - `bytes`: the uploaded file content; no file system path is ever used (Requirement 17.7).
 * - `profile`: untrusted; validated with `checkImportProfile` before use.
 * - `accountScopeId`: Account_Scope_ID assigned to every accepted movement (Requirement 5.18).
 *
 * Deterministic: the same bytes, profile, Account_Scope_ID and Currency_Table
 * always yield a deep-equal Import_Result with the same Movement_IDs.
 * Never throws (Requirement 5.14).
 */
export function importCsv(bytes: Uint8Array, profile: ImportProfile, accountScopeId: string, options: ImportCsvOptions = {}): Result<ImportResult, FileErrorCode> {
  try {
    return runImport(bytes, profile, accountScopeId, options);
  } catch {
    return err("IMPORT_INTERNAL_ERROR");
  }
}
