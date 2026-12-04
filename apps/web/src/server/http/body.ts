import { err, ok, type Result } from "@fiscalbridge/financial-contracts";
import { MAX_REQUEST_BODY_BYTES } from "./constants";

/*
 * Bounded request body reading (Requirements 17.3, 17.7; design §9).
 *
 * - A declared `Content-Length` above the limit is rejected before any byte is
 *   read; the body stream is cancelled.
 * - Without a usable `Content-Length` (chunked upload), bytes are counted while
 *   streaming and reading stops at the first byte past the limit.
 * - Either way the limit is 2 MB + 64 KB = 2,162,688 bytes (inclusive):
 *   exactly that many bytes are accepted, one more is PAYLOAD_TOO_LARGE.
 * - Everything stays in memory; nothing is written to disk and no path is
 *   derived from the request (Requirement 17.7).
 *
 * Multipart bodies are parsed only after the size check, from the in-memory
 * bytes, with the platform `FormData` parser (undici). Malformed input is a
 * BODY_INVALID result, never a thrown exception.
 */

export type BodyErrorCode = "PAYLOAD_TOO_LARGE" | "BODY_INVALID" | "UNSUPPORTED_MEDIA_TYPE";

const DECIMAL = /^[0-9]{1,16}$/;

/**
 * The declared Content-Length: a number, `undefined` when absent, or
 * BODY_INVALID when malformed.
 */
export function declaredContentLength(headers: Headers): Result<number | undefined, "BODY_INVALID"> {
  const raw = headers.get("content-length");
  if (raw === null) return ok(undefined);
  const text = raw.trim();
  if (!DECIMAL.test(text)) return err("BODY_INVALID");
  return ok(Number(text));
}

/** PAYLOAD_TOO_LARGE when the declared Content-Length exceeds `limit`; BODY_INVALID when it is malformed. */
export function checkDeclaredLength(headers: Headers, limit = MAX_REQUEST_BODY_BYTES): Result<void, "PAYLOAD_TOO_LARGE" | "BODY_INVALID"> {
  const declared = declaredContentLength(headers);
  if (!declared.ok) return declared;
  return declared.value !== undefined && declared.value > limit ? err("PAYLOAD_TOO_LARGE") : ok(undefined);
}

async function cancelQuietly(stream: ReadableStream<Uint8Array> | null): Promise<void> {
  try {
    await stream?.cancel();
  } catch {
    // The stream is already closed or errored; nothing else to release.
  }
}

/** Reads the whole body into memory, at most `limit` bytes. */
export async function readBodyBytes(request: Request, limit = MAX_REQUEST_BODY_BYTES): Promise<Result<Uint8Array<ArrayBuffer>, "PAYLOAD_TOO_LARGE" | "BODY_INVALID">> {
  const declared = checkDeclaredLength(request.headers, limit);
  if (!declared.ok) {
    await cancelQuietly(request.body);
    return declared;
  }
  const stream = request.body;
  if (stream === null) return ok(new Uint8Array(0));

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return err("PAYLOAD_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch {
    // The client aborted or the stream errored.
    return err("BODY_INVALID");
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return ok(bytes);
}

/** Media type of the Content-Type header, lower-cased, without parameters. */
export function mediaType(headers: Headers): string | undefined {
  const raw = headers.get("content-type");
  if (raw === null) return undefined;
  const type = raw.split(";", 1)[0]?.trim().toLowerCase();
  return type === undefined || type === "" ? undefined : type;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Reads and parses a JSON body (`application/json`). The value is untrusted:
 * callers validate it with a Contracts schema before use (Requirement 3.6).
 */
export async function readJsonBody(request: Request, limit = MAX_REQUEST_BODY_BYTES): Promise<Result<unknown, BodyErrorCode>> {
  if (mediaType(request.headers) !== "application/json") {
    await cancelQuietly(request.body);
    return err("UNSUPPORTED_MEDIA_TYPE");
  }
  const bytes = await readBodyBytes(request, limit);
  if (!bytes.ok) return bytes;
  try {
    return ok(JSON.parse(UTF8.decode(bytes.value)) as unknown);
  } catch {
    return err("BODY_INVALID");
  }
}

/** Reads a `multipart/form-data` body in memory and parses it after the size check. */
export async function readMultipartForm(request: Request, limit = MAX_REQUEST_BODY_BYTES): Promise<Result<FormData, BodyErrorCode>> {
  const contentType = request.headers.get("content-type");
  if (mediaType(request.headers) !== "multipart/form-data" || contentType === null || !/;\s*boundary=/i.test(contentType)) {
    await cancelQuietly(request.body);
    return err("UNSUPPORTED_MEDIA_TYPE");
  }
  const bytes = await readBodyBytes(request, limit);
  if (!bytes.ok) return bytes;
  try {
    const form = await new Response(bytes.value, { headers: { "content-type": contentType } }).formData();
    return ok(form);
  } catch {
    return err("BODY_INVALID");
  }
}
