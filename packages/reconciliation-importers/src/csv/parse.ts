import { err, ok, type Result } from "@fiscalbridge/financial-contracts";
import { decodeUtf8, MAX_FILE_BYTES, type DecodeErrorCode } from "./decode.js";

/**
 * RFC 4180 CSV parsing with file-level guards (Requirements 5.1, 5.8, 5.22, 17.7).
 *
 * Grammar (strict RFC 4180, with the configured delimiter):
 * - A field is either unquoted (no `"`, delimiter, CR or LF inside) or starts
 *   with `"` and ends at the next `"` not followed by another `"`; `""` inside a
 *   quoted field is one literal `"`. Quoted fields may contain the delimiter,
 *   CR and LF, which are kept literally.
 * - Records end with CRLF, LF or a lone CR. A final line terminator is optional.
 * - Field text is returned exactly as read: no trimming and no evaluation of
 *   leading `=`, `+`, `-` or `@` (Requirement 5.9).
 *
 * `CSV_MALFORMED` covers every grammar violation, because guessing what a
 * broken field means could change an amount or a reference:
 * - a quoted field not closed before the end of the file (Requirement 5.8);
 * - a closing quote followed by anything other than the delimiter, a line
 *   terminator or the end of the file (`"12"34`);
 * - a `"` inside an unquoted field (`12"34`, or `a, "b"` with a space before the quote).
 *
 * Row numbers: `rowNumber` is the 1-based ordinal of the record in the file,
 * counting the header and blank records. It is the row number a spreadsheet
 * application shows, and it stays stable for a given file, which Row_Errors
 * and the Movement_ID derivation rely on. A quoted field with line breaks
 * keeps its record on one row number.
 *
 * Blank records: a record that is a single unquoted field containing nothing
 * or only whitespace holds no data and cannot be a transaction. Blank records
 * before the header are skipped, so the first non-blank record is the header
 * (Requirement 5.1). Blank records after the header are not data rows: they do
 * not count toward the row total or the 5,000-row limit, and `blankRowCount`
 * reports how many were skipped. Every other record is returned as a data row,
 * even when all its fields are empty (`,,,`), a quoted empty field (`""`) or a
 * wrong field count, so later validation can report it as a Row_Error instead
 * of dropping it.
 *
 * Header names (Requirement 5.22): `HEADER_INVALID` when a name is empty after
 * trimming, when two names have the same `headerKey`, or when a name's key is
 * `__proto__`. The last case keeps Original_Values (keyed by header name)
 * valid: JavaScript objects and Zod records cannot hold an own `__proto__`
 * key, and the contracts validator rejects it with `RESERVED_KEY`.
 *
 * Error precedence: the parser reads the file once, front to back, and stops
 * at the first file-level condition it meets: `CSV_MALFORMED`,
 * `HEADER_INVALID` (when the header record completes) or `TOO_MANY_ROWS` (when
 * the 5,001st data row completes). `EMPTY_FILE` is returned at the end when the
 * file has no header or no data rows. Identical input always yields the same code.
 *
 * Cost: one linear pass over the text. Memory is bounded by the text size,
 * which is bounded by `MAX_FILE_BYTES`; parsing stops at the first row beyond
 * `MAX_DATA_ROWS`. Never throws.
 */

/** Largest accepted number of data rows. One more is `TOO_MANY_ROWS`. */
export const MAX_DATA_ROWS = 5000;

export type CsvDelimiter = "," | ";" | "\t";

export type CsvParseErrorCode = "FILE_TOO_LARGE" | "CSV_MALFORMED" | "EMPTY_FILE" | "TOO_MANY_ROWS" | "HEADER_INVALID";

export type CsvReadErrorCode = DecodeErrorCode | CsvParseErrorCode;

/** One CSV record with its 1-based row number in the file. */
export interface CsvRow {
  readonly rowNumber: number;
  readonly fields: readonly string[];
}

export interface ParsedCsv {
  /** The first non-blank record, with header names exactly as read. */
  readonly header: CsvRow;
  /** Data rows in file order; at least one, at most `MAX_DATA_ROWS`. */
  readonly rows: readonly CsvRow[];
  /** Blank records skipped after the header (see module documentation). */
  readonly blankRowCount: number;
}

const QUOTE = 0x22;
const CR = 0x0d;
const LF = 0x0a;

/**
 * Comparison key of a header name: trimmed, NFC-normalized and case-folded
 * (upper- then lower-case, locale-independent, so `Straße` equals `STRASSE`).
 * Column_Mapping proposal and lookup use the same key.
 */
export function headerKey(name: string): string {
  return name.trim().normalize("NFC").toUpperCase().toLowerCase();
}

function isHeaderValid(names: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const name of names) {
    const key = headerKey(name);
    if (key === "" || key === "__proto__" || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

interface ParsedRecord {
  readonly fields: string[];
  readonly blank: boolean;
}

/**
 * Parses CSV text that is already decoded (see `readCsv` for bytes).
 * Text longer than `MAX_FILE_BYTES` UTF-16 code units is `FILE_TOO_LARGE`:
 * UTF-8 decoding never produces more code units than bytes, so every text
 * from an accepted file passes, and direct callers stay bounded too.
 */
export function parseCsv(text: string, delimiter: CsvDelimiter): Result<ParsedCsv, CsvParseErrorCode> {
  if (text.length > MAX_FILE_BYTES) return err("FILE_TOO_LARGE");
  const delim = delimiter.charCodeAt(0);
  const length = text.length;
  let index = 0;

  /** Reads one record starting at `index`; advances `index` past its line terminator. */
  const readRecord = (): Result<ParsedRecord, "CSV_MALFORMED"> => {
    const fields: string[] = [];
    let quoted = false;
    for (;;) {
      if (index < length && text.charCodeAt(index) === QUOTE) {
        quoted = true;
        index += 1;
        let value = "";
        let start = index;
        for (;;) {
          const close = text.indexOf('"', index);
          if (close === -1) return err("CSV_MALFORMED");
          if (text.charCodeAt(close + 1) === QUOTE) {
            value += text.slice(start, close + 1);
            index = close + 2;
            start = index;
            continue;
          }
          value += text.slice(start, close);
          index = close + 1;
          break;
        }
        if (index < length) {
          const next = text.charCodeAt(index);
          if (next !== delim && next !== CR && next !== LF) return err("CSV_MALFORMED");
        }
        fields.push(value);
      } else {
        const start = index;
        while (index < length) {
          const code = text.charCodeAt(index);
          if (code === delim || code === CR || code === LF) break;
          if (code === QUOTE) return err("CSV_MALFORMED");
          index += 1;
        }
        fields.push(text.slice(start, index));
      }
      if (index < length && text.charCodeAt(index) === delim) {
        index += 1;
        continue;
      }
      break;
    }
    if (index < length) {
      if (text.charCodeAt(index) === CR) index += 1;
      if (index < length && text.charCodeAt(index) === LF) index += 1;
    }
    const blank = !quoted && fields.length === 1 && (fields[0] ?? "").trim() === "";
    return ok({ fields, blank });
  };

  let header: CsvRow | undefined;
  const rows: CsvRow[] = [];
  let blankRowCount = 0;
  let rowNumber = 0;

  while (index < length) {
    rowNumber += 1;
    const record = readRecord();
    if (!record.ok) return record;
    if (record.value.blank) {
      if (header !== undefined) blankRowCount += 1;
      continue;
    }
    const row: CsvRow = { rowNumber, fields: record.value.fields };
    if (header === undefined) {
      if (!isHeaderValid(row.fields)) return err("HEADER_INVALID");
      header = row;
      continue;
    }
    if (rows.length === MAX_DATA_ROWS) return err("TOO_MANY_ROWS");
    rows.push(row);
  }

  if (header === undefined || rows.length === 0) return err("EMPTY_FILE");
  return ok({ header, rows, blankRowCount });
}

/**
 * Decodes in-memory file bytes as UTF-8 and parses them as CSV
 * (Requirements 5.1, 5.8, 17.7). Byte-level guards run first:
 * `FILE_TOO_LARGE`, then `INVALID_ENCODING`, then the parser conditions.
 * Never throws for any byte input.
 */
export function readCsv(bytes: Uint8Array, delimiter: CsvDelimiter): Result<ParsedCsv, CsvReadErrorCode> {
  const decoded = decodeUtf8(bytes);
  if (!decoded.ok) return decoded;
  return parseCsv(decoded.value, delimiter);
}
