/*
 * Minimal RFC 4180 reader for the export CSV (comma delimiter, `"` quoting with
 * doubled inner quotes, CRLF or LF record ends). Test-only: throws on a quote
 * that is never closed, so a malformed export fails the test loudly.
 */

export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;
  const endField = (): void => {
    record.push(field);
    field = "";
  };
  const endRecord = (): void => {
    endField();
    records.push(record);
    record = [];
  };
  while (index < text.length) {
    const char = text.charAt(index);
    if (quoted) {
      if (char === '"') {
        if (text.charAt(index + 1) === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === ",") {
      endField();
    } else if (char === "\r" && text.charAt(index + 1) === "\n") {
      endRecord();
      index += 1;
    } else if (char === "\n") {
      endRecord();
    } else {
      field += char;
    }
    index += 1;
  }
  if (quoted) throw new Error("CSV ends inside a quoted field");
  // A final record without a line break.
  if (field !== "" || record.length > 0) endRecord();
  return records;
}

/** Records as objects keyed by the header row. */
export function csvObjects(text: string): { readonly header: readonly string[]; readonly rows: readonly Readonly<Record<string, string>>[] } {
  const [header, ...body] = parseCsv(text);
  if (header === undefined) throw new Error("CSV has no header row");
  const rows = body.map((cells, rowIndex) => {
    if (cells.length !== header.length) throw new Error(`CSV record ${String(rowIndex + 2)} has ${String(cells.length)} fields, header has ${String(header.length)}`);
    return Object.fromEntries(header.map((name, column) => [name, cells[column] ?? ""]));
  });
  return { header, rows };
}
