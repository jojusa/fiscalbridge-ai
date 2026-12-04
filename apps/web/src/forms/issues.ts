import { codeMessage, isMessageKey } from "../i18n/t";

/*
 * Validation issues of the HTTP_API (`{ path, code, message }`, paths such as
 * `body.feeMaxAmount.USD`) attached to form fields (Requirements 11.8, 17.2).
 */

export interface FieldIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** Issues whose path is `path` or lies below it (`body.feeKeywords` covers `body.feeKeywords.2`). */
export function issuesAt(issues: readonly FieldIssue[], path: string): FieldIssue[] {
  return issues.filter((issue) => issue.path === path || issue.path.startsWith(`${path}.`));
}

/** Issues not covered by any of `paths` (shown in the form summary only). */
export function issuesOutside(issues: readonly FieldIssue[], paths: readonly string[]): FieldIssue[] {
  return issues.filter((issue) => !paths.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)));
}

/** Display text of an issue: the catalog message of its code, else the message the API sent. */
export function issueText(issue: Pick<FieldIssue, "code" | "message">): string {
  return isMessageKey(`code.${issue.code}`) || issue.message === "" ? codeMessage(issue.code) : issue.message;
}

/** A DOM id fragment for a field path (`body.feeMaxAmount.USD` → `body-feeMaxAmount-USD`). */
export function fieldDomId(path: string): string {
  return path.replace(/[^A-Za-z0-9_-]/g, "-");
}
