import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { err, ok, type Result } from "./result.js";
import { EvidenceSchema, type Evidence } from "./schemas/reconciliation.js";

/**
 * Hashing helpers for Movement_ID, file content hash, profile fingerprint,
 * Match/Anomaly IDs, Evidence_Hash and the Demo_Session ID hash.
 *
 * SHA-256 comes from `@noble/hashes` (audited, no `node:` modules); this package
 * never implements cryptography itself (financial invariant 3).
 */

/** Lowercase hex SHA-256 digest of raw bytes, or of a string encoded as UTF-8. */
export function sha256Hex(input: Uint8Array | string): string {
  return bytesToHex(sha256(typeof input === "string" ? utf8ToBytes(input) : input));
}

export type CanonicalJsonErrorCode = "CANONICAL_JSON_UNSUPPORTED_VALUE" | "CANONICAL_JSON_TOO_DEEP";

/** Deepest nesting accepted by `canonicalJson`. */
export const MAX_CANONICAL_DEPTH = 64;

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Keys sorted by UTF-16 code units, the order of RFC 8785. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Canonical JSON: object keys sorted, no whitespace, deterministic for equal values.
 *
 * - `bigint` is written as its base-10 string, exactly as the Money JSON codec
 *   writes Minor_Units, so a decoded contract and its JSON form hash the same.
 * - Numbers must be safe integers (`-0` is written as `0`). Fractions, NaN and
 *   Infinity are rejected: their text form is not portable across languages.
 * - Object properties whose value is `undefined` are omitted, like optional fields.
 * - `undefined` elsewhere, functions, symbols, non-plain objects (Date, Map,
 *   class instances), cycles and nesting deeper than `MAX_CANONICAL_DEPTH`
 *   return an error code instead of throwing.
 */
export function canonicalJson(value: unknown): Result<string, CanonicalJsonErrorCode> {
  const ancestors = new Set<object>();

  const write = (current: unknown, depth: number): Result<string, CanonicalJsonErrorCode> => {
    if (depth > MAX_CANONICAL_DEPTH) return err("CANONICAL_JSON_TOO_DEEP");
    switch (typeof current) {
      case "string":
        return ok(JSON.stringify(current));
      case "boolean":
        return ok(current ? "true" : "false");
      case "bigint":
        return ok(JSON.stringify(current.toString()));
      case "number":
        return Number.isSafeInteger(current) ? ok(current === 0 ? "0" : String(current)) : err("CANONICAL_JSON_UNSUPPORTED_VALUE");
      case "object": {
        if (current === null) return ok("null");
        if (ancestors.has(current)) return err("CANONICAL_JSON_UNSUPPORTED_VALUE");
        ancestors.add(current);
        const parts: string[] = [];
        if (Array.isArray(current)) {
          for (const element of current as readonly unknown[]) {
            const written = write(element, depth + 1);
            if (!written.ok) return written;
            parts.push(written.value);
          }
          ancestors.delete(current);
          return ok(`[${parts.join(",")}]`);
        }
        if (!isPlainObject(current)) return err("CANONICAL_JSON_UNSUPPORTED_VALUE");
        const record = current as Record<string, unknown>;
        for (const key of Object.keys(record).sort(compareKeys)) {
          const property = record[key];
          if (property === undefined) continue;
          const written = write(property, depth + 1);
          if (!written.ok) return written;
          parts.push(`${JSON.stringify(key)}:${written.value}`);
        }
        ancestors.delete(current);
        return ok(`{${parts.join(",")}}`);
      }
      default:
        return err("CANONICAL_JSON_UNSUPPORTED_VALUE");
    }
  };

  return write(value, 0);
}

/** SHA-256 (lowercase hex) of the canonical JSON of `value`. */
export function canonicalHash(value: unknown): Result<string, CanonicalJsonErrorCode> {
  const json = canonicalJson(value);
  return json.ok ? ok(sha256Hex(json.value)) : json;
}

/**
 * SHA-256 of the canonical JSON array of `parts`. Cannot fail, which suits ID
 * derivation, e.g. a Match ID from a rule ID and the sorted Movement_IDs.
 */
export function hashParts(parts: readonly string[]): string {
  return sha256Hex(`[${parts.map((part) => JSON.stringify(part)).join(",")}]`);
}

export type EvidenceHashErrorCode = "EVIDENCE_INVALID";

/**
 * Evidence_Hash: lowercase hex SHA-256 of the canonical JSON of the Evidence in
 * its JSON form (Minor_Units as base-10 strings). Returns `EVIDENCE_INVALID`
 * when the value does not satisfy the Evidence schema.
 */
export function evidenceHash(evidence: Evidence): Result<string, EvidenceHashErrorCode> {
  const encoded = EvidenceSchema.safeEncode(evidence);
  if (!encoded.success) return err("EVIDENCE_INVALID");
  const hash = canonicalHash(encoded.data);
  return hash.ok ? hash : err("EVIDENCE_INVALID");
}
