// Inline validation issues of one form field (Requirements 11.8, 17.2). The
// field references this list with `aria-describedby` and sets `aria-invalid`.

import { issueText, type FieldIssue } from "../forms/issues";
import { ui } from "./ui";

export interface FieldIssuesProps {
  readonly id: string;
  readonly issues: readonly FieldIssue[];
}

export function FieldIssues({ id, issues }: FieldIssuesProps) {
  if (issues.length === 0) return null;
  return (
    <ul id={id} className="flex flex-col gap-0.5">
      {issues.map((issue, index) => (
        <li key={`${issue.path}-${issue.code}-${String(index)}`} className={ui.issue}>
          {issueText(issue)}
        </li>
      ))}
    </ul>
  );
}

/** The `aria-describedby` value for a field with an optional hint and its issue list. */
export function describedBy(hintId: string | undefined, issuesId: string, issues: readonly FieldIssue[]): string | undefined {
  const ids = [hintId, issues.length > 0 ? issuesId : undefined].filter((id): id is string => id !== undefined);
  return ids.length > 0 ? ids.join(" ") : undefined;
}
