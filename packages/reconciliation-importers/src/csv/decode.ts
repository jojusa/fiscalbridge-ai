import { err, ok, type Result } from "@fiscalbridge/financial-contracts";

/**
 * UTF-8 decoding of an uploaded file held in memory (Requirements 5.1, 5.8, 17.7).
 *
 * The importer only ever receives bytes; it never reads a file system path.
 */

/** Largest accepted file: 2 MB (2 × 1024 × 1024 bytes). One byte more is `FILE_TOO_LARGE`. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export type DecodeErrorCode = "FILE_TOO_LARGE" | "INVALID_ENCODING";

/** The part of the web-standard `TextDecoder` used here. */
interface FatalUtf8Decoder {
  decode(input: Uint8Array): string;
}

type FatalUtf8DecoderConstructor = new (
  label: "utf-8",
  options: { readonly fatal: true; readonly ignoreBOM: false },
) => FatalUtf8Decoder;

/**
 * `TextDecoder` is a web-standard global (Node.js, browsers, Deno, Bun), not a
 * `node:` module. The package compiles with `lib: ES2023` and no ambient
 * types, so the global is read through `globalThis` with a local type instead
 * of a global declaration that would leak into consumers.
 *
 * A runtime without `TextDecoder` is an unsupported environment, not an input
 * condition, so it throws instead of returning an error code.
 */
function createFatalUtf8Decoder(): FatalUtf8Decoder {
  const Decoder = (globalThis as unknown as { TextDecoder?: FatalUtf8DecoderConstructor }).TextDecoder;
  if (Decoder === undefined) {
    throw new Error("reconciliation-importers requires the web-standard TextDecoder global");
  }
  // `ignoreBOM: false` makes the decoder strip exactly one leading byte order mark.
  return new Decoder("utf-8", { fatal: true, ignoreBOM: false });
}

/**
 * Decodes file bytes as strict UTF-8.
 *
 * - More than `MAX_FILE_BYTES` bytes → `FILE_TOO_LARGE`, checked before decoding.
 * - Any invalid UTF-8 sequence (overlong forms, surrogates, truncated
 *   sequences, bytes above U+10FFFF) → `INVALID_ENCODING`. Nothing is replaced
 *   with U+FFFD, so no amount or reference can change silently.
 * - One leading byte order mark (EF BB BF) is removed. A second one is kept as
 *   U+FEFF in the text.
 *
 * Never throws for any byte input.
 */
export function decodeUtf8(bytes: Uint8Array): Result<string, DecodeErrorCode> {
  if (bytes.byteLength > MAX_FILE_BYTES) return err("FILE_TOO_LARGE");
  const decoder = createFatalUtf8Decoder();
  try {
    return ok(decoder.decode(bytes));
  } catch {
    // A fatal TextDecoder throws a TypeError on malformed input.
    return err("INVALID_ENCODING");
  }
}
