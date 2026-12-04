import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES } from "./decode.js";
import { headerKey, MAX_DATA_ROWS, parseCsv, readCsv, type CsvDelimiter, type ParsedCsv } from "./parse.js";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function parsedRows(text: string, delimiter: CsvDelimiter = ","): ParsedCsv {
  const result = parseCsv(text, delimiter);
  if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
  return result.value;
}

describe("parseCsv: RFC 4180 records", () => {
  it("returns the header and data rows with their row numbers", () => {
    const parsed = parsedRows("date,amount,reference\n2026-01-05,100.00,INV-1\n2026-01-06,-5.00,INV-2\n");
    expect(parsed.header).toEqual({ rowNumber: 1, fields: ["date", "amount", "reference"] });
    expect(parsed.rows).toEqual([
      { rowNumber: 2, fields: ["2026-01-05", "100.00", "INV-1"] },
      { rowNumber: 3, fields: ["2026-01-06", "-5.00", "INV-2"] },
    ]);
    expect(parsed.blankRowCount).toBe(0);
  });

  it.each([
    [",", "a,b\n1,2"],
    [";", "a;b\n1;2"],
    ["\t", "a\tb\n1\t2"],
  ] as const)("splits on the configured delimiter %j only", (delimiter, text) => {
    expect(parsedRows(text, delimiter).rows[0]?.fields).toEqual(["1", "2"]);
  });

  it("does not split on a delimiter other than the configured one", () => {
    expect(parsedRows("a;b\n1,5;2", ";").rows[0]?.fields).toEqual(["1,5", "2"]);
  });

  it("accepts CRLF, LF and lone CR line terminators and an optional final terminator", () => {
    for (const text of ["h\r\n1\r\n2\r\n", "h\n1\n2\n", "h\r1\r2\r", "h\n1\n2"]) {
      expect(parsedRows(text).rows.map((row) => row.fields)).toEqual([["1"], ["2"]]);
    }
  });

  it("keeps delimiters, line breaks and escaped quotes inside quoted fields", () => {
    const parsed = parsedRows('h1,h2,h3\n"a,b","line1\r\nline2","say ""hi"""\n4,5,6');
    expect(parsed.rows).toEqual([
      { rowNumber: 2, fields: ["a,b", "line1\r\nline2", 'say "hi"'] },
      { rowNumber: 3, fields: ["4", "5", "6"] },
    ]);
  });

  it("returns field text literally, without trimming or evaluating formulas", () => {
    expect(parsedRows("a,b,c,d,e\n=1+1,+2,-3,@SUM(A1), padded ").rows[0]?.fields).toEqual([
      "=1+1",
      "+2",
      "-3",
      "@SUM(A1)",
      " padded ",
    ]);
  });

  it("keeps empty fields, including a trailing empty field", () => {
    expect(parsedRows("a,b,c\n,,\n1,,").rows.map((row) => row.fields)).toEqual([
      ["", "", ""],
      ["1", "", ""],
    ]);
  });

  it("returns ragged rows unchanged so validation can report COLUMN_COUNT_MISMATCH", () => {
    expect(parsedRows("a,b,c\n1,2\n1,2,3,4").rows.map((row) => row.fields.length)).toEqual([2, 4]);
  });
});

describe("parseCsv: blank records", () => {
  it("uses the first non-blank record as the header", () => {
    const parsed = parsedRows("\n  \r\n\nh1,h2\n1,2");
    expect(parsed.header).toEqual({ rowNumber: 4, fields: ["h1", "h2"] });
    expect(parsed.rows).toEqual([{ rowNumber: 5, fields: ["1", "2"] }]);
    expect(parsed.blankRowCount).toBe(0);
  });

  it("skips blank records after the header, counts them and keeps row numbers stable", () => {
    const parsed = parsedRows("h1,h2\n1,2\n\n   \n3,4\n\n");
    expect(parsed.rows).toEqual([
      { rowNumber: 2, fields: ["1", "2"] },
      { rowNumber: 5, fields: ["3", "4"] },
    ]);
    expect(parsed.blankRowCount).toBe(3);
  });

  it("keeps records that hold a delimiter or a quoted empty field", () => {
    const parsed = parsedRows('h1,h2\n,\n""\n');
    expect(parsed.rows).toEqual([
      { rowNumber: 2, fields: ["", ""] },
      { rowNumber: 3, fields: [""] },
    ]);
    expect(parsed.blankRowCount).toBe(0);
  });

  it("numbers a multi-line quoted record as one row", () => {
    expect(parsedRows('h\n"a\nb"\nc').rows).toEqual([
      { rowNumber: 2, fields: ["a\nb"] },
      { rowNumber: 3, fields: ["c"] },
    ]);
  });
});

describe("parseCsv: file-level errors", () => {
  it.each([
    ["unclosed quote at end of file", 'h1,h2\n1,"open'],
    ["unclosed quote after an escaped quote", 'h\n"a""'],
    ["text after a closing quote", 'h1,h2\n"12"34,5'],
    ["quote inside an unquoted field", 'h1,h2\n12"34,5'],
    ["space before an opening quote", 'h1,h2\n1, "2"'],
    ["unclosed quote in the header", '"h1,h2\n1,2'],
  ])("returns CSV_MALFORMED for %s", (_label, text) => {
    expect(parseCsv(text, ",")).toEqual({ ok: false, error: "CSV_MALFORMED" });
  });

  it.each([
    ["empty text", ""],
    ["only blank lines", "\n \r\n\t\n"],
    ["header without data rows", "date,amount\n"],
    ["header followed by blank lines only", "date,amount\n\n\n"],
  ])("returns EMPTY_FILE for %s", (_label, text) => {
    expect(parseCsv(text, ",")).toEqual({ ok: false, error: "EMPTY_FILE" });
  });

  it("accepts 5,000 data rows and rejects 5,001 with TOO_MANY_ROWS", () => {
    const body = (count: number): string => `h\n${Array.from({ length: count }, (_, i) => String(i)).join("\n")}`;
    const atLimit = parseCsv(body(MAX_DATA_ROWS), ",");
    expect(atLimit.ok && atLimit.value.rows.length).toBe(5000);
    expect(parseCsv(body(MAX_DATA_ROWS + 1), ",")).toEqual({ ok: false, error: "TOO_MANY_ROWS" });
  });

  it("does not count blank records toward the row limit", () => {
    const text = `h\n${Array.from({ length: MAX_DATA_ROWS }, (_, i) => `${String(i)}\n`).join("\n")}`;
    const parsed = parseCsv(text, ",");
    expect(parsed.ok && parsed.value.rows.length).toBe(MAX_DATA_ROWS);
  });

  it("stops at the first file-level condition in reading order", () => {
    expect(parseCsv('h,h\n1,"open', ",")).toEqual({ ok: false, error: "HEADER_INVALID" });
    expect(parseCsv('a,b\n1,2"\n', ",")).toEqual({ ok: false, error: "CSV_MALFORMED" });
  });

  it("returns FILE_TOO_LARGE for text longer than the file limit", () => {
    expect(parseCsv("a".repeat(MAX_FILE_BYTES + 1), ",")).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
  });
});

describe("parseCsv: header validation", () => {
  it.each([
    ["an empty header name", "date,,amount\n1,2,3"],
    ["a whitespace-only header name", "date,  ,amount\n1,2,3"],
    ["a trailing delimiter in the header", "date,amount,\n1,2,"],
    ["duplicate names after trimming", "date, amount,amount \n1,2,3"],
    ["duplicate names after case-folding", "Date,DATE\n1,2"],
    ["duplicate names after full case-folding", "Straße,STRASSE\n1,2"],
    ["duplicate names in different Unicode normal forms", "Descripci\u00f3n,Descripcio\u0301n\n1,2"],
    ["a __proto__ header name", "date,__proto__\n1,2"],
    ["a __proto__ header name with spaces", "date, __PROTO__ \n1,2"],
  ])("returns HEADER_INVALID for %s", (_label, text) => {
    expect(parseCsv(text, ",")).toEqual({ ok: false, error: "HEADER_INVALID" });
  });

  it("keeps header names exactly as read", () => {
    expect(parsedRows(" Date ,Amount\n1,2").header.fields).toEqual([" Date ", "Amount"]);
  });

  it("allows other reserved-looking names such as constructor", () => {
    expect(parsedRows("constructor,prototype\n1,2").header.fields).toEqual(["constructor", "prototype"]);
  });
});

describe("headerKey", () => {
  it("trims, normalizes to NFC and case-folds", () => {
    expect(headerKey("  Fecha ")).toBe("fecha");
    expect(headerKey("STRASSE")).toBe(headerKey("Straße"));
    expect(headerKey("Descripcio\u0301n")).toBe(headerKey("DESCRIPCI\u00d3N"));
  });
});

describe("readCsv", () => {
  it("decodes bytes, strips the BOM and parses the CSV", () => {
    const parsed = readCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("date;importe\n2026-01-05;1.234,56")]), ";");
    expect(parsed).toEqual({
      ok: true,
      value: {
        header: { rowNumber: 1, fields: ["date", "importe"] },
        rows: [{ rowNumber: 2, fields: ["2026-01-05", "1.234,56"] }],
        blankRowCount: 0,
      },
    });
  });

  it("returns byte-level errors before parser errors", () => {
    expect(readCsv(new Uint8Array([0x22, 0xff]), ",")).toEqual({ ok: false, error: "INVALID_ENCODING" });
    expect(readCsv(new Uint8Array(MAX_FILE_BYTES + 1).fill(0x22), ",")).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
  });

  it("returns EMPTY_FILE for an input that is only a BOM", () => {
    expect(readCsv(new Uint8Array([0xef, 0xbb, 0xbf]), ",")).toEqual({ ok: false, error: "EMPTY_FILE" });
  });

  it("parses a 2 MB file holding one maximum-size quoted field", () => {
    const quoted = `h\n"${"x".repeat(MAX_FILE_BYTES - 4)}"`;
    expect(utf8(quoted).byteLength).toBe(MAX_FILE_BYTES);
    const parsed = readCsv(utf8(quoted), ",");
    expect(parsed.ok && parsed.value.rows[0]?.fields[0]?.length).toBe(MAX_FILE_BYTES - 4);
  });

  it("parses a 2 MB file of escaped quotes", () => {
    const pairs = (MAX_FILE_BYTES - 4) / 2;
    const escapes = `h\n"${'""'.repeat(pairs)}"`;
    expect(utf8(escapes).byteLength).toBe(MAX_FILE_BYTES);
    const parsed = readCsv(utf8(escapes), ",");
    expect(parsed.ok && parsed.value.rows[0]?.fields[0]).toBe('"'.repeat(pairs));
  });

  it("parses a 2 MB file of empty fields", () => {
    const delimiters = `h\n${",".repeat(MAX_FILE_BYTES - 2)}`;
    const parsed = readCsv(utf8(delimiters), ",");
    expect(parsed.ok && parsed.value.rows[0]?.fields.length).toBe(MAX_FILE_BYTES - 1);
  });
});
