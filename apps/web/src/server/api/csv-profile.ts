import "server-only";

import { ok, type ColumnMapping, type ImportProfile, type MovementSource, type Result } from "@fiscalbridge/financial-contracts";
import {
  decodeUtf8,
  proposeProfileAndMapping,
  readCsv,
  type CsvDelimiter,
  type CsvReadErrorCode,
} from "@fiscalbridge/reconciliation-importers";

/*
 * Import_Profile proposal for an uploaded CSV (Requirement 5.2): the header row
 * is read with the importer's own RFC 4180 parser, and the proposed default
 * profile for the source gets the detected (or requested) delimiter. Bytes stay
 * in memory (Requirement 17.7).
 */

export const CSV_DELIMITERS: readonly CsvDelimiter[] = Object.freeze([",", ";", "\t"]);

/** Characters of the file start inspected for delimiter detection. */
const DETECTION_WINDOW = 64 * 1024;

/**
 * The delimiter that occurs most often, outside quotes, in the first non-blank
 * line. Ties and a line without any delimiter give `,` (the Default_Format_Profile).
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts = new Map<CsvDelimiter, number>(CSV_DELIMITERS.map((delimiter) => [delimiter, 0]));
  const limit = Math.min(text.length, DETECTION_WINDOW);
  let inQuotes = false;
  let sawContent = false;
  for (let index = 0; index < limit; index += 1) {
    const char = text.charAt(index);
    if (char === '"') {
      inQuotes = !inQuotes;
      sawContent = true;
      continue;
    }
    if (inQuotes) continue;
    if (char === "\n" || char === "\r") {
      if (sawContent) break;
      continue;
    }
    const count = counts.get(char as CsvDelimiter);
    if (count !== undefined) {
      counts.set(char as CsvDelimiter, count + 1);
      sawContent = true;
    } else if (char.trim() !== "") {
      sawContent = true;
    }
  }
  let best: CsvDelimiter = ",";
  let bestCount = 0;
  for (const delimiter of CSV_DELIMITERS) {
    const count = counts.get(delimiter) ?? 0;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

export interface ProfileProposal {
  readonly delimiter: CsvDelimiter;
  readonly header: readonly string[];
  readonly dataRowCount: number;
  readonly profile: ImportProfile;
  readonly mapping: ColumnMapping;
}

/** Reads the CSV header and proposes the default Import_Profile and Column_Mapping for `source`. */
export function proposeForCsv(
  bytes: Uint8Array,
  source: MovementSource,
  requestedDelimiter?: CsvDelimiter,
): Result<ProfileProposal, CsvReadErrorCode> {
  let delimiter = requestedDelimiter;
  if (delimiter === undefined) {
    const text = decodeUtf8(bytes);
    if (!text.ok) return text;
    delimiter = detectDelimiter(text.value);
  }
  const parsed = readCsv(bytes, delimiter);
  if (!parsed.ok) return parsed;
  const header = parsed.value.header.fields;
  const proposal = proposeProfileAndMapping(header, source);
  const profile: ImportProfile = { ...proposal.profile, format: { ...proposal.profile.format, delimiter } };
  return ok({ delimiter, header, dataRowCount: parsed.value.rows.length, profile, mapping: proposal.mapping });
}
