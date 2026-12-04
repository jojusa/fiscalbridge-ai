import { describe, expect, it } from "vitest";
import { decodeUtf8, MAX_FILE_BYTES } from "./decode.js";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("decodeUtf8", () => {
  it("decodes valid UTF-8, including multi-byte characters", () => {
    expect(decodeUtf8(utf8("date,descripción\n2026-01-05,Comisión €"))).toEqual({
      ok: true,
      value: "date,descripción\n2026-01-05,Comisión €",
    });
  });

  it("strips exactly one leading byte order mark", () => {
    const bom = [0xef, 0xbb, 0xbf];
    expect(decodeUtf8(new Uint8Array([...bom, 0x61]))).toEqual({ ok: true, value: "a" });
    expect(decodeUtf8(new Uint8Array([...bom, ...bom, 0x61]))).toEqual({ ok: true, value: "\uFEFFa" });
  });

  it("keeps a byte order mark that is not at the start", () => {
    expect(decodeUtf8(new Uint8Array([0x61, 0xef, 0xbb, 0xbf]))).toEqual({ ok: true, value: "a\uFEFF" });
  });

  it.each([
    ["lone continuation byte", [0x61, 0x80]],
    ["truncated two-byte sequence", [0x61, 0xc3]],
    ["overlong encoding of '/'", [0xc0, 0xaf]],
    ["UTF-16 surrogate", [0xed, 0xa0, 0x80]],
    ["code point above U+10FFFF", [0xf4, 0x90, 0x80, 0x80]],
    ["Latin-1 byte", [0x43, 0x6f, 0x6d, 0x69, 0x73, 0x69, 0xf3, 0x6e]],
  ])("rejects invalid UTF-8 (%s) with INVALID_ENCODING", (_label, bytes) => {
    expect(decodeUtf8(new Uint8Array(bytes))).toEqual({ ok: false, error: "INVALID_ENCODING" });
  });

  it("accepts exactly 2 MB and rejects one byte more with FILE_TOO_LARGE", () => {
    expect(MAX_FILE_BYTES).toBe(2_097_152);
    const atLimit = new Uint8Array(MAX_FILE_BYTES).fill(0x61);
    const decoded = decodeUtf8(atLimit);
    expect(decoded.ok && decoded.value.length).toBe(MAX_FILE_BYTES);
    expect(decodeUtf8(new Uint8Array(MAX_FILE_BYTES + 1).fill(0x61))).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
  });

  it("checks the size before the encoding", () => {
    expect(decodeUtf8(new Uint8Array(MAX_FILE_BYTES + 1).fill(0xff))).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
  });

  it("decodes an empty input to an empty string", () => {
    expect(decodeUtf8(new Uint8Array(0))).toEqual({ ok: true, value: "" });
  });
});
