import { z } from "zod";
import { CODED_MESSAGE, coded } from "./schemas/issue.js";
import { CONTRACT_VERSION } from "./schemas/primitives.js";
import { isVersionedContract } from "./schemas/versioned.js";

/** One validation problem: dotted field path (`""` for the root), stable code and message. */
export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

/** Codes for Zod issues whose message carries no `CODE: ` prefix. */
const ZOD_ISSUE_CODES: Readonly<Record<string, string>> = {
  invalid_type: "INVALID_TYPE",
  too_big: "TOO_BIG",
  too_small: "TOO_SMALL",
  invalid_format: "INVALID_FORMAT",
  not_multiple_of: "NOT_MULTIPLE_OF",
  unrecognized_keys: "UNRECOGNIZED_KEY",
  invalid_union: "INVALID_UNION",
  invalid_key: "INVALID_KEY",
  invalid_element: "INVALID_ELEMENT",
  invalid_value: "INVALID_VALUE",
  custom: "INVALID_VALUE",
};

/** A missing required value is `REQUIRED`; other messages fall back to Zod defaults. */
const contextErrorMap = (issue: { code?: string; input?: unknown }): string | undefined =>
  issue.code === "invalid_type" && issue.input === undefined ? coded("REQUIRED", "Required value is missing") : undefined;

function formatPath(path: readonly PropertyKey[]): string {
  return path.map((segment) => (typeof segment === "symbol" ? segment.toString() : String(segment))).join(".");
}

function toIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => {
    const match = CODED_MESSAGE.exec(issue.message);
    const code = match?.[1] ?? ZOD_ISSUE_CODES[issue.code] ?? "INVALID_VALUE";
    const message = match?.[2] ?? issue.message;
    return { path: formatPath(issue.path), code, message };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Finds own `__proto__` keys anywhere in the input (JSON.parse creates them).
 * Zod drops such keys silently; reporting them keeps every value traceable.
 * Iterative and cycle-safe, so adversarial nesting cannot overflow the stack.
 */
function reservedKeyIssues(input: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<object>();
  const stack: { value: unknown; path: PropertyKey[] }[] = [{ value: input, path: [] }];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined || typeof entry.value !== "object" || entry.value === null) continue;
    const value = entry.value;
    if (seen.has(value)) continue;
    seen.add(value);
    for (const key of Object.keys(value)) {
      const path = [...entry.path, key];
      if (key === "__proto__") {
        issues.push({ path: formatPath(path), code: "RESERVED_KEY", message: "The key __proto__ is not allowed" });
        continue;
      }
      stack.push({ value: (value as Record<string, unknown>)[key], path });
    }
  }
  return issues.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Validates untrusted input against a contract schema and returns either the
 * typed value or the list of issues (Requirement 3.3).
 *
 * For a top-level contract, a declared `contractVersion` other than
 * `CONTRACT_VERSION` returns only `UNSUPPORTED_CONTRACT_VERSION`, before any
 * other check (Requirement 3.4). Never throws for any input.
 */
export function validate<S extends z.ZodType>(schema: S, input: unknown): ValidationResult<z.output<S>> {
  if (isVersionedContract(schema) && isRecord(input) && Object.hasOwn(input, "contractVersion")) {
    if (input.contractVersion !== CONTRACT_VERSION) {
      return {
        ok: false,
        issues: [
          {
            path: "contractVersion",
            code: "UNSUPPORTED_CONTRACT_VERSION",
            message: `Only contractVersion ${String(CONTRACT_VERSION)} is supported`,
          },
        ],
      };
    }
  }
  const reserved = reservedKeyIssues(input);
  if (reserved.length > 0) return { ok: false, issues: reserved };
  const parsed = schema.safeParse(input, { error: contextErrorMap });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issues: toIssues(parsed.error) };
}

/**
 * Encodes a typed contract value into its JSON-safe form (bigint Minor_Units
 * become base-10 strings). Returns issues when the value breaks the schema.
 */
export function encodeContract<S extends z.ZodType>(schema: S, value: z.output<S>): ValidationResult<z.input<S>> {
  const encoded = schema.safeEncode(value, { error: contextErrorMap });
  return encoded.success ? { ok: true, value: encoded.data } : { ok: false, issues: toIssues(encoded.error) };
}

/** Serializes a typed contract value to JSON text through `encodeContract`. */
export function serializeContract<S extends z.ZodType>(schema: S, value: z.output<S>): ValidationResult<string> {
  const encoded = encodeContract(schema, value);
  return encoded.ok ? { ok: true, value: JSON.stringify(encoded.value) } : encoded;
}

/** Parses JSON text and validates it. Malformed JSON is reported as `JSON_INVALID`. */
export function parseContractJson<S extends z.ZodType>(schema: S, text: string): ValidationResult<z.output<S>> {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { ok: false, issues: [{ path: "", code: "JSON_INVALID", message: "Input is not valid JSON" }] };
  }
  return validate(schema, input);
}
