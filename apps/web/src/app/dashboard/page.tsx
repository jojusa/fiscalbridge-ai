// Executive dashboard (Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 1.5):
// per-currency figures, the per-date timeline when the run spans two or more
// dates, and the full movement table (search, filters, sort, 50-row pages),
// all for the session's latest Reconciliation_Run. Figures are use case
// outputs; the page only lays them out.

import { MOVEMENT_STATUSES } from "@fiscalbridge/financial-contracts";
import { currencyIndicators } from "@fiscalbridge/reconciliation-application";
import type { Metadata } from "next";
import { RunEmptyState } from "../../components/empty-state";
import { CurrencyCard, TimelineLegend, TimelineTable } from "../../components/results/dashboard-panels";
import { MovementSection } from "../../components/results/movement-section";
import { ResultsHeader } from "../../components/results/results-header";
import { ui } from "../../components/ui";
import { MOVEMENT_FIELDS, paramValues, type RawSearchParams } from "../../forms/table-query";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { getCurrentRun } from "../../server/pages/current-run";
import { loadMovementSection } from "../../server/pages/movement-section";

export const metadata: Metadata = { title: t("dashboard.title") };

interface PageProps {
  readonly searchParams: Promise<RawSearchParams>;
}

export default async function DashboardPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const { sessionId, latestRunId } = await getCurrentRun();
  const empty = (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("dashboard.title")} lead={t("dashboard.lead")} />
      <RunEmptyState />
    </div>
  );
  if (sessionId === undefined || latestRunId === null) return empty;

  const scope = { sessionId, runId: latestRunId };
  const { useCases, currencyTable } = getAppContainer();
  const [dashboard, section] = await Promise.all([useCases.getDashboard(scope), loadMovementSection(scope, raw)]);
  if (!dashboard.ok || section === undefined) return empty;
  const view = dashboard.value;

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("dashboard.title")} lead={t("dashboard.lead")} run={view.run} />

      <section aria-labelledby="figures-title" className="flex flex-col gap-4">
        <h2 id="figures-title" className={ui.sectionTitle}>
          {t("dashboard.figuresTitle")}
        </h2>
        <p className={ui.hint}>{t("dashboard.figuresHint")}</p>
        <div className="flex flex-col gap-4">
          {view.currencies.map((figures) => (
            <CurrencyCard key={figures.currency} figures={figures} indicators={currencyIndicators(figures)} />
          ))}
        </div>
      </section>

      {view.showTimeline ? (
        <section aria-labelledby="timeline-title" className="flex flex-col gap-4">
          <h2 id="timeline-title" className={ui.sectionTitle}>
            {t("dashboard.timelineTitle")}
          </h2>
          <p className={ui.hint}>{t("dashboard.timelineHint")}</p>
          <TimelineLegend />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">
            {view.timeline.map((timeline) => (
              <TimelineTable key={timeline.currency} timeline={timeline} />
            ))}
          </div>
        </section>
      ) : null}

      <MovementSection
        basePath="/dashboard"
        values={paramValues(raw, MOVEMENT_FIELDS)}
        fields={MOVEMENT_FIELDS}
        result={section}
        statusOptions={MOVEMENT_STATUSES}
        currencies={currencyTable.codes}
        title={t("dashboard.movementsTitle")}
        caption={t("dashboard.movementsCaption")}
        emptyText={t("table.noMovements")}
        idPrefix="movements"
      />
    </div>
  );
}
