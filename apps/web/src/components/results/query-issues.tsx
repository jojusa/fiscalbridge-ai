// Inline error for invalid table parameters in the URL (Requirement 17.2):
// the codes and `query.<param>` paths, plus a link that clears the filters.
// The screen keeps rendering; nothing throws.

import type { ValidationIssue } from "@fiscalbridge/financial-contracts";
import Link from "next/link";
import { t } from "../../i18n/t";
import { ApiErrorAlert } from "../api-error-alert";
import { ui } from "../ui";

export interface QueryIssuesProps {
  readonly issues: readonly ValidationIssue[];
  /** Link that removes this table's parameters. */
  readonly clearHref: string;
}

export function QueryIssues({ issues, clearHref }: QueryIssuesProps) {
  return (
    <div className="flex flex-col gap-2" data-testid="query-issues">
      <ApiErrorAlert error={{ status: 400, code: "VALIDATION_FAILED", message: "", issues }} hint={t("table.queryInvalidHint")} />
      <p>
        <Link prefetch={false} href={clearHref} className={ui.link}>
          {t("table.clearFilters")}
        </Link>
      </p>
    </div>
  );
}
