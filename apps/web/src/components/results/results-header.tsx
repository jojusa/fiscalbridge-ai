// Title block of the result screens with the run identification from the
// use case view (Run ID, account, creation time, Run_Version). The Run ID is
// shown in its short form with a copy button for the full value.

import type { RunHeader } from "@fiscalbridge/reconciliation-application";
import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import { IdChip } from "../id-chip";
import { ui } from "../ui";

export interface ResultsHeaderProps {
  readonly title: string;
  readonly lead: string;
  readonly run?: RunHeader;
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 rounded-full border border-fb-border bg-fb-surface px-3 py-1">
      <dt className="text-fb-muted">{label}</dt>
      <dd className="min-w-0 font-mono text-fb-text">{children}</dd>
    </div>
  );
}

export function ResultsHeader({ title, lead, run }: ResultsHeaderProps) {
  return (
    <header className="flex flex-col gap-2">
      <h1 className={ui.pageTitle}>{title}</h1>
      <p className={ui.lead}>{lead}</p>
      {run === undefined ? null : (
        <dl className="mt-1 flex flex-wrap gap-2 text-xs" data-testid="run-header">
          <Fact label={t("results.runId")}>
            <IdChip id={run.runId} kind="run" />
          </Fact>
          <Fact label={t("results.account")}>{run.accountScopeId}</Fact>
          <Fact label={t("results.createdAt")}>{run.createdAt}</Fact>
          <Fact label={t("results.runVersion")}>{run.runVersion}</Fact>
        </dl>
      )}
    </header>
  );
}
