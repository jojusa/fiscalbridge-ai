// Reconciled transactions (Requirements 11.1, 11.6, 11.7, 1.5): the
// Auto_Reconciled and Manually_Reconciled Matches of the latest run (50 per
// page, URL parameter `matchPage`) and the movement table limited to those two
// Movement_Status values (URL parameters of the movement table, `page`).

import { MatchQuerySchema } from "@fiscalbridge/reconciliation-application";
import type { MatchStatus, MovementStatus } from "@fiscalbridge/financial-contracts";
import type { Metadata } from "next";
import { RunEmptyState } from "../../components/empty-state";
import { MatchTable } from "../../components/results/match-table";
import { MovementSection } from "../../components/results/movement-section";
import { Pagination } from "../../components/results/pagination";
import { QueryIssues } from "../../components/results/query-issues";
import { ResultsHeader } from "../../components/results/results-header";
import { ui } from "../../components/ui";
import {
  MOVEMENT_FIELDS,
  RECONCILED_MATCH_FIELDS,
  paramValues,
  parseTableQuery,
  tableHref,
  valuesOutside,
  type RawSearchParams,
} from "../../forms/table-query";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { getCurrentRun } from "../../server/pages/current-run";
import { loadMovementSection } from "../../server/pages/movement-section";

export const metadata: Metadata = { title: t("reconciled.title") };

const RECONCILED_MATCH_STATUSES: readonly MatchStatus[] = ["Auto_Reconciled", "Manually_Reconciled"];
const RECONCILED_MOVEMENT_STATUSES: readonly MovementStatus[] = ["Auto_Reconciled", "Manually_Reconciled"];
const SCREEN_FIELDS = [...MOVEMENT_FIELDS, ...RECONCILED_MATCH_FIELDS];

interface PageProps {
  readonly searchParams: Promise<RawSearchParams>;
}

export default async function ReconciledPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const { sessionId, latestRunId } = await getCurrentRun();
  const empty = (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("reconciled.title")} lead={t("reconciled.lead")} />
      <RunEmptyState />
    </div>
  );
  if (sessionId === undefined || latestRunId === null) return empty;

  const scope = { sessionId, runId: latestRunId };
  const { useCases, currencyTable } = getAppContainer();
  const values = paramValues(raw, SCREEN_FIELDS);
  const matchQuery = parseTableQuery(MatchQuerySchema, raw, RECONCILED_MATCH_FIELDS);
  const [matches, section] = await Promise.all([
    matchQuery.ok ? useCases.listMatches({ ...scope, query: { ...matchQuery.input, statuses: [...RECONCILED_MATCH_STATUSES] } }) : undefined,
    loadMovementSection(scope, raw, RECONCILED_MOVEMENT_STATUSES),
  ]);
  if (section === undefined || (matches !== undefined && !matches.ok)) return empty;

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("reconciled.title")} lead={t("reconciled.lead")} {...(matches === undefined ? {} : { run: matches.value.run })} />

      <section aria-labelledby="matches-title" className="flex flex-col gap-4">
        <h2 id="matches-title" className={ui.sectionTitle}>
          {t("reconciled.matchesTitle")}
        </h2>
        {matches === undefined ? (
          <QueryIssues
            issues={matchQuery.ok ? [] : matchQuery.issues}
            clearHref={tableHref("/reconciled", valuesOutside(values, RECONCILED_MATCH_FIELDS))}
          />
        ) : (
          <>
            <MatchTable page={matches.value.page} caption={t("reconciled.matchesCaption")} emptyText={t("reconciled.noMatches")} />
            <Pagination
              basePath="/reconciled"
              values={values}
              param="matchPage"
              page={matches.value.page.page}
              totalPages={matches.value.page.totalPages}
              totalRows={matches.value.page.totalRows}
              pageSize={matches.value.page.pageSize}
              label={t("table.paginationLabel", { table: t("reconciled.matchesTitle") })}
            />
          </>
        )}
      </section>

      <MovementSection
        basePath="/reconciled"
        values={values}
        fields={MOVEMENT_FIELDS}
        result={section}
        statusOptions={RECONCILED_MOVEMENT_STATUSES}
        currencies={currencyTable.codes}
        title={t("reconciled.movementsTitle")}
        caption={t("reconciled.movementsCaption")}
        emptyText={t("table.noMovements")}
        idPrefix="reconciled-movements"
      />
    </div>
  );
}
