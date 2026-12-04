/**
 * Stable issue codes carried by schema error messages.
 *
 * Zod lets a schema customize only the message of a built-in check, so every
 * FiscalBridge schema writes its messages as `"<CODE>: <text>"` through `coded`.
 * `validate` splits that prefix back into `{ code, message }`. Messages without
 * a prefix get a code derived from the Zod issue kind (see `validate.ts`).
 */

/** Matches a coded message: an upper-snake-case code, `": "`, then the text. */
export const CODED_MESSAGE = /^([A-Z][A-Z0-9_]*): ([\s\S]*)$/;

/** Builds a coded message understood by `validate`. */
export function coded(code: string, text: string): string {
  return `${code}: ${text}`;
}

/**
 * Error option for a schema whose type or format failure has one stable code.
 * Returns `undefined` for a missing value so the generic `REQUIRED` code applies.
 */
export function codedError(code: string, text: string): { error: (issue: { input?: unknown }) => string | undefined } {
  return { error: (issue) => (issue.input === undefined ? undefined : coded(code, text)) };
}
