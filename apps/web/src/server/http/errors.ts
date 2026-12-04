import type { ValidationIssue } from "@fiscalbridge/financial-contracts";
import { codeMessage, isMessageKey } from "../../i18n/t";

/*
 * HTTP_API error model (design §9 and "Error Handling"; Requirements 9.7,
 * 14.3, 14.7, 14.9, 17.2, 17.3, 17.4).
 *
 * Every error response is JSON with one envelope:
 *
 *   { "error": { "code": "VERSION_CONFLICT", "message": "…", "issues": [{ "path", "code", "message" }] } }
 *
 * `message` comes from the message catalog; `issues` appears only on 400
 * validation responses. No stack trace, exception message or internal detail
 * is ever included.
 *
 * Not found: every `*_NOT_FOUND` code (run, import, match, anomaly, session)
 * maps to one uniform 404 body with code NOT_FOUND, so a resource of another
 * Demo_Session is indistinguishable from a missing one (Requirements 9.7, 14.3).
 *
 * Unknown codes are not guessed: they become 500 INTERNAL_ERROR, and the caller
 * logs the original code (see `handler.ts`).
 */

export type HttpStatus = 400 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 503;

/** Error codes the HTTP_API itself produces (in addition to use case codes). */
export type HttpErrorCode =
  | "VALIDATION_FAILED"
  | "BODY_INVALID"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMIT_EXCEEDED"
  | "CROSS_SITE_REQUEST_REJECTED"
  | "INTERNAL_ERROR";

/**
 * Status per known code. Grouped by status; the design §9 table fixes the
 * decision codes (400 REASON_INVALID, 404 MATCH_NOT_FOUND, 409 for the
 * concurrency and transition codes) and the limit codes (413, 429, 503).
 */
const STATUS_GROUPS: readonly (readonly [HttpStatus, readonly string[]])[] = [
  [
    400,
    [
      // HTTP_API boundary
      "VALIDATION_FAILED",
      "BODY_INVALID",
      // Identifier and input shape checks of the use cases
      "SESSION_ID_INVALID",
      "IDEMPOTENCY_KEY_INVALID",
      "IMPORT_ID_INVALID",
      "RUN_ID_INVALID",
      "MATCH_ID_INVALID",
      "ANOMALY_ID_INVALID",
      "RUN_VERSION_INVALID",
      "REASON_INVALID",
      "QUERY_INVALID",
      "EXPORT_FORMAT_INVALID",
      "SOURCE_INVALID",
      "PROFILE_SOURCE_MISMATCH",
      "IMPORT_SOURCE_MISMATCH",
      "ACCOUNT_SCOPE_ID_INVALID",
      "RULE_CONFIG_INVALID",
      "UNSUPPORTED_CONTRACT_VERSION",
      "MOVEMENT_INVALID",
      "DUPLICATE_MOVEMENT_ID",
      // File-level import errors (Requirement 5.8 and profile checks)
      "FILE_TOO_LARGE",
      "TOO_MANY_ROWS",
      "INVALID_ENCODING",
      "EMPTY_FILE",
      "CSV_MALFORMED",
      "HEADER_INVALID",
      "MAPPING_INCOMPLETE",
      "FORMAT_PROFILE_INVALID",
      "IMPORT_PROFILE_INVALID",
    ],
  ],
  // CSRF defence of the state-changing API requests (handler.ts).
  [403, ["CROSS_SITE_REQUEST_REJECTED"]],
  [404, ["NOT_FOUND", "RUN_NOT_FOUND", "IMPORT_NOT_FOUND", "MATCH_NOT_FOUND", "ANOMALY_NOT_FOUND", "SESSION_NOT_FOUND"]],
  [
    409,
    ["VERSION_CONFLICT", "IDEMPOTENCY_KEY_CONFLICT", "INVALID_TRANSITION", "MOVEMENT_ALREADY_RECONCILED", "ACCOUNT_SCOPE_MISMATCH"],
  ],
  [413, ["PAYLOAD_TOO_LARGE"]],
  [415, ["UNSUPPORTED_MEDIA_TYPE"]],
  [429, ["SESSION_LIMIT_EXCEEDED", "RATE_LIMIT_EXCEEDED"]],
  [500, ["INTERNAL_ERROR", "IMPORT_RESULT_INVALID", "IMPORT_INTERNAL_ERROR"]],
  [503, ["CAPACITY_EXCEEDED"]],
];

/** Known code → HTTP status. */
export const HTTP_STATUS_BY_CODE: ReadonlyMap<string, HttpStatus> = new Map(
  STATUS_GROUPS.flatMap(([status, codes]) => codes.map((code) => [code, status] as const)),
);

/** Codes whose details must not leave the server: they answer with a generic body. */
const GENERIC_BODY: Readonly<Partial<Record<HttpStatus, HttpErrorCode>>> = Object.freeze({
  404: "NOT_FOUND",
  500: "INTERNAL_ERROR",
});

export interface ApiErrorIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface ApiErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly issues?: readonly ApiErrorIssue[];
  };
}

/** Status and public code for `code`. Unknown codes → 500 INTERNAL_ERROR (`known: false`). */
export function resolveErrorCode(code: string): { readonly status: HttpStatus; readonly publicCode: string; readonly known: boolean } {
  const status = HTTP_STATUS_BY_CODE.get(code);
  if (status === undefined) return { status: 500, publicCode: "INTERNAL_ERROR", known: false };
  return { status, publicCode: GENERIC_BODY[status] ?? code, known: true };
}

/** Issue message from the catalog when the code has one, else the contract's own message. */
function issueMessage(issue: ValidationIssue): string {
  return isMessageKey(`code.${issue.code}`) ? codeMessage(issue.code) : issue.message;
}

const MAX_ISSUES = 50;

/** Issues for a 400 body: path, code and message only, at most 50. */
export function toApiIssues(issues: readonly ValidationIssue[]): ApiErrorIssue[] {
  return issues.slice(0, MAX_ISSUES).map((issue) => ({ path: issue.path, code: issue.code, message: issueMessage(issue) }));
}

export interface ErrorResponseOptions {
  /** Validation issues (400 only). */
  readonly issues?: readonly ValidationIssue[];
  /** Seconds for the `Retry-After` header (429). */
  readonly retryAfterSeconds?: number;
}

function jsonHeaders(): Headers {
  return new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
}

/** The JSON error response for a use case or boundary code. */
export function errorResponse(code: string, options: ErrorResponseOptions = {}): Response {
  const { status, publicCode } = resolveErrorCode(code);
  const issues = status === 400 && options.issues !== undefined && options.issues.length > 0 ? toApiIssues(options.issues) : undefined;
  const body: ApiErrorBody = {
    error: { code: publicCode, message: codeMessage(publicCode), ...(issues === undefined ? {} : { issues }) },
  };
  const headers = jsonHeaders();
  if (options.retryAfterSeconds !== undefined && Number.isSafeInteger(options.retryAfterSeconds) && options.retryAfterSeconds > 0) {
    headers.set("Retry-After", String(options.retryAfterSeconds));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

/** 400 VALIDATION_FAILED with the issues (codes and field paths). */
export function validationErrorResponse(issues: readonly ValidationIssue[]): Response {
  return errorResponse("VALIDATION_FAILED", { issues });
}

/** The uniform 404 used for missing and foreign resources alike. */
export function notFoundResponse(): Response {
  return errorResponse("NOT_FOUND");
}
