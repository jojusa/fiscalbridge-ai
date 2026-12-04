// Anomaly center (Requirements 11.1, 11.7, 1.5): anomalies of the latest run
// grouped by Anomaly_Type with counts, each with its involved movements, the
// Evidence figures, links to the related Matches and an "Explain" link to the
// match detail screen with the anomaly preselected (URL contract in
// `components/results/links.ts`). URL parameters: `types` (filter) and `page`
// (50 anomalies per page).
//
// FB-UX-01: an overview band (totals, critical priority, categories), a guide to
// the difference between engine evidence and AI explanations, and groups
// ordered by review priority (the fixed table in anomaly-classification.ts).

import { ANOMALY_TYPES, type AnomalyType } from "@fiscalbridge/financial-contracts";
import { AnomalyQuerySchema, type AnomalyRow } from "@fiscalbridge/reconciliation-application";
import type { Metadata } from "next";
import Link from "next/link";
import { ANOMALY_CLASSES, CATEGORY_LABELS, compareTypes } from "../../components/anomalies/anomaly-classification";
import { AnomalyCard } from "../../components/anomalies/anomaly-card";
import { AnomalySummary, EvidenceGuide } from "../../components/anomalies/anomaly-summary";
import { PriorityChip } from "../../components/anomalies/priority-chip";
import { RunEmptyState } from "../../components/empty-state";
import { Pagination } from "../../components/results/pagination";
import { QueryIssues } from "../../components/results/query-issues";
import { ResultsHeader } from "../../components/results/results-header";
import { StatusBadge } from "../../components/status-badge";
import { ui } from "../../components/ui";
import { ANOMALY_FIELDS, parseTableQuery, tableHref, valuesOutside, type RawSearchParams } from "../../forms/table-query";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { getCurrentRun } from "../../server/pages/current-run";

export const metadata: Metadata = { title: t("anomalies.title") };

interface PageProps {
  readonly searchParams: Promise<RawSearchParams>;
}

/** Rows of one page grouped by type, most urgent type first (priority, then contract order). */
function groupByType(rows: readonly AnomalyRow[]): { readonly type: AnomalyType; readonly rows: readonly AnomalyRow[] }[] {
  const groups = new Map<AnomalyType, AnomalyRow[]>();
  for (const row of rows) {
    const group = groups.get(row.type);
    if (group === undefined) groups.set(row.type, [row]);
    else group.push(row);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => compareTypes(a, b, ANOMALY_TYPES))
    .map(([type, items]) => ({ type, rows: items }));
}

export default async function AnomaliesPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const { sessionId, latestRunId } = await getCurrentRun();
  const empty = (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("anomalies.title")} lead={t("anomalies.lead")} />
      <RunEmptyState />
    </div>
  );
  if (sessionId === undefined || latestRunId === null) return empty;

  const scope = { sessionId, runId: latestRunId };
  const query = parseTableQuery(AnomalyQuerySchema, raw, ANOMALY_FIELDS);
  if (!query.ok) {
    return (
      <div className="flex flex-col gap-6">
        <ResultsHeader title={t("anomalies.title")} lead={t("anomalies.lead")} />
        <QueryIssues issues={query.issues} clearHref={tableHref("/anomalies", valuesOutside(query.values, ANOMALY_FIELDS))} />
      </div>
    );
  }
  const listed = await getAppContainer().useCases.listAnomalies({ ...scope, query: query.input });
  if (!listed.ok) return empty;
  const view = listed.value;
  const selected = new Set(query.parsed.types ?? []);
  const total = view.typeCounts.reduce((sum, entry) => sum + entry.count, 0);

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("anomalies.title")} lead={t("anomalies.lead")} run={view.run} />

      <AnomalySummary typeCounts={view.typeCounts} />
      <EvidenceGuide />

      <nav aria-label={t("anomalies.filterLabel")}>
        <ul className="flex flex-wrap gap-2">
          <li>
            <Link
              prefetch={false}
              href="/anomalies"
              aria-current={selected.size === 0 ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${selected.size === 0 ? "border-fb-ink bg-fb-ink text-fb-on-ink" : "border-fb-border-strong bg-fb-surface hover:bg-fb-slate-100"}`}
            >
              {t("anomalies.all")}
              <span className="font-mono">{total}</span>
            </Link>
          </li>
          {view.typeCounts.map((entry) => {
            const current = selected.size === 1 && selected.has(entry.type);
            return (
              <li key={entry.type}>
                <Link
                  prefetch={false}
                  href={tableHref("/anomalies", {}, { types: entry.type })}
                  aria-current={current ? "page" : undefined}
                  aria-label={t("dashboard.anomalyLinkAria", { label: t(`anomalyType.${entry.type}`), count: entry.count })}
                  className={`inline-flex items-center gap-2 rounded-full border px-2 py-0.5 ${current ? "border-fb-ink ring-2 ring-fb-ink" : "border-transparent hover:bg-fb-slate-100"}`}
                  data-anomaly-type={entry.type}
                >
                  <StatusBadge kind="anomaly" value={entry.type} />{" "}
                  <span className={`font-mono text-sm ${entry.count === 0 ? "text-fb-muted" : "font-semibold"}`}>{entry.count}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {view.page.rows.length === 0 ? (
        <p className="text-fb-muted" data-testid="no-anomalies">
          {t("anomalies.none")}
        </p>
      ) : (
        groupByType(view.page.rows).map((group) => {
          const klass = ANOMALY_CLASSES[group.type];
          return (
            <section key={group.type} aria-labelledby={`group-${group.type}`} className="flex flex-col gap-3" data-anomaly-group={group.type}>
              <div className="flex flex-col gap-1 border-b border-fb-border pb-2">
                <h2 id={`group-${group.type}`} className={`${ui.sectionTitle} flex flex-wrap items-center gap-2`}>
                  {t(`anomalyType.${group.type}`)}
                  <span className="font-mono text-base text-fb-muted">
                    {t("anomalies.groupCount", { count: view.typeCounts.find((entry) => entry.type === group.type)?.count ?? group.rows.length })}
                  </span>
                  <PriorityChip priority={klass.priority} />
                </h2>
                <p className="text-xs text-fb-muted">{t(CATEGORY_LABELS[klass.category].label)}</p>
              </div>
              <div className="flex flex-col gap-3">
                {group.rows.map((row) => (
                  <AnomalyCard key={row.anomalyId} row={row} runId={view.run.runId} />
                ))}
              </div>
            </section>
          );
        })
      )}

      <Pagination
        basePath="/anomalies"
        values={query.values}
        param="page"
        page={view.page.page}
        totalPages={view.page.totalPages}
        totalRows={view.page.totalRows}
        pageSize={view.page.pageSize}
        label={t("table.paginationLabel", { table: t("anomalies.title") })}
      />
    </div>
  );
}
