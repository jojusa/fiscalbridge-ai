// Pending movements (Requirements 11.1, 11.6, 8.10, 1.5): the
// Pending_Review and Unmatched movements of the latest run with the movement
// table filters, movements freed by a Reversal highlighted, and the run's
// Reversal history (who, when, why) in commit order.

import type { ReversalEntry } from "@fiscalbridge/reconciliation-application";
import type { Metadata } from "next";
import Link from "next/link";
import { RunEmptyState } from "../../components/empty-state";
import { IdChip } from "../../components/id-chip";
import { matchHref } from "../../components/results/links";
import { MovementSection } from "../../components/results/movement-section";
import { MovementTable } from "../../components/results/movement-table";
import { ResultsHeader } from "../../components/results/results-header";
import { TableScroll } from "../../components/table-scroll";
import { ui } from "../../components/ui";
import { abbreviateId } from "../../format/identifier";
import { PENDING_MOVEMENT_FIELDS, paramValues, type RawSearchParams } from "../../forms/table-query";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { getCurrentRun } from "../../server/pages/current-run";
import { loadPendingSection } from "../../server/pages/movement-section";

export const metadata: Metadata = { title: t("pending.title") };

/** Characters of the actor hash shown; the full lowercase hex SHA-256 is in the title attribute. */
const ACTOR_PREFIX_LENGTH = 12;

interface PageProps {
  readonly searchParams: Promise<RawSearchParams>;
}

function ReversalHistory({ entries }: { readonly entries: readonly ReversalEntry[] }) {
  return (
    <section aria-labelledby="reversals-title" className="flex flex-col gap-4">
      <h2 id="reversals-title" className={ui.sectionTitle}>
        {t("pending.reversalsTitle")}
      </h2>
      {entries.length === 0 ? (
        <p className="text-fb-muted" data-testid="no-reversals">
          {t("pending.noReversals")}
        </p>
      ) : (
        <TableScroll label={t("pending.reversalsCaption")}>
          <table className={ui.table} data-testid="reversal-history">
            <caption className="sr-only">{t("pending.reversalsCaption")}</caption>
            <thead>
              <tr>
                <th scope="col" className={ui.th}>
                  {t("pending.col.when")}
                </th>
                <th scope="col" className={ui.th}>
                  {t("table.col.match")}
                </th>
                <th scope="col" className={ui.th}>
                  {t("pending.col.movements")}
                </th>
                <th scope="col" className={ui.th}>
                  {t("pending.col.reason")}
                </th>
                <th scope="col" className={ui.th}>
                  {t("pending.col.actor")}
                </th>
                <th scope="col" className={`${ui.th} text-right`}>
                  {t("pending.col.runVersion")}
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={`${entry.matchId}-${String(entry.runVersion)}`}>
                  <td className={`${ui.tdCompact} font-mono whitespace-nowrap`}>{entry.timestamp}</td>
                  <td className={ui.td}>
                    <Link prefetch={false} href={matchHref(entry.matchId)} className={ui.link} aria-label={t("table.viewMatchId", { matchId: abbreviateId(entry.matchId) })}>
                      {t(`rule.${entry.ruleId}`)}
                    </Link>
                    <span className="block">
                      <IdChip id={entry.matchId} kind="match" />
                    </span>
                  </td>
                  <td className={ui.td}>
                    <span className="flex items-center gap-1 text-xs">
                      {t("pending.bankLabel")}
                      <IdChip id={entry.bankMovementId} kind="movement" />
                    </span>
                    <span className="flex items-center gap-1 text-xs">
                      {t("pending.ledgerLabel")}
                      <IdChip id={entry.ledgerMovementId} kind="movement" />
                    </span>
                  </td>
                  <td className={`${ui.td} max-w-80 break-words whitespace-pre-line`}>{entry.reason}</td>
                  <td className={`${ui.td} font-mono text-xs`} title={entry.actor}>
                    {entry.actor.slice(0, ACTOR_PREFIX_LENGTH)}
                  </td>
                  <td className={`${ui.td} text-right font-mono`}>{entry.runVersion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  );
}

export default async function PendingPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const { sessionId, latestRunId } = await getCurrentRun();
  const empty = (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("pending.title")} lead={t("pending.lead")} />
      <RunEmptyState />
    </div>
  );
  if (sessionId === undefined || latestRunId === null) return empty;

  const scope = { sessionId, runId: latestRunId };
  const loaded = await loadPendingSection(scope, raw);
  if (loaded === undefined) return empty;
  // With invalid URL parameters the history is still shown, from an unfiltered query.
  const history = loaded.ok ? loaded.view : await getAppContainer().useCases.listPendingMovements(scope).then((r) => (r.ok ? r.value : undefined));
  if (history === undefined) return empty;

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("pending.title")} lead={t("pending.lead")} run={history.run} />
      <ReversalHistory entries={history.reversalHistory} />
      {history.freedMovements.length === 0 ? null : (
        <section aria-labelledby="freed-title" className="flex flex-col gap-4">
          <h2 id="freed-title" className={ui.sectionTitle}>
            {t("pending.freedTitle")}
          </h2>
          <p className={ui.hint}>{t("pending.freedHint")}</p>
          <MovementTable
            basePath="/pending"
            values={{}}
            page={{
              rows: history.freedMovements,
              page: 1,
              pageSize: history.freedMovements.length,
              totalRows: history.freedMovements.length,
              totalPages: 1,
            }}
            sortBy="source"
            sortDirection="asc"
            sortable={false}
            caption={t("pending.freedCaption")}
            emptyText={t("pending.noMovements")}
            testId="freed-movements"
          />
        </section>
      )}
      <MovementSection
        basePath="/pending"
        values={paramValues(raw, PENDING_MOVEMENT_FIELDS)}
        fields={PENDING_MOVEMENT_FIELDS}
        result={loaded.section}
        currencies={getAppContainer().currencyTable.codes}
        title={t("pending.movementsTitle")}
        caption={t("pending.movementsCaption")}
        emptyText={t("pending.noMovements")}
        idPrefix="pending-movements"
      />
    </div>
  );
}
