// Error summary for a failed HTTP_API call: the catalog message of the error
// code, the code itself and every validation issue with its field path
// (Requirement 17.2). All values render as escaped text.

import type { ApiFailure } from "../client/api";
import { issueText } from "../forms/issues";
import { codeMessage, t } from "../i18n/t";

export interface ApiErrorAlertProps {
  readonly error: ApiFailure;
  /** Extra guidance shown under the message. */
  readonly hint?: string;
}

export function ApiErrorAlert({ error, hint }: ApiErrorAlertProps) {
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-fb-md border border-tone-crimson-border bg-tone-crimson-bg px-4 py-3 text-tone-crimson-fg">
      <p className="font-semibold">{codeMessage(error.code)}</p>
      <p className="text-sm">{t("error.codeLabel", { code: error.code })}</p>
      {hint === undefined ? null : <p className="text-sm">{hint}</p>}
      {error.issues.length === 0 ? null : (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {error.issues.map((issue, index) => (
            <li key={`${issue.path}-${issue.code}-${String(index)}`}>
              <span className="font-mono break-all">{issue.path}</span>
              {": "}
              {issueText(issue)}
              <span className="text-xs"> ({issue.code})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
