// Manual review (Requirements 9.1, 9.6, 11.1, 8.11, 1.5): approve or reject
// matches pending review, or reverse a reconciled match. A `view` parameter
// chooses the list; a `match` parameter selects one match and shows its key
// facts and the decision form (a client component that posts the decision with
// the loaded Run_Version and an idempotency key, and asks for confirmation
// before a reversal).

import type { MatchStatus } from "@fiscalbridge/financial-contracts";
import type { MatchRow } from "@fiscalbridge/reconciliation-application";
import type { Metadata } from "next";
import Link from "next/link";
import { RunEmptyState } from "../../components/empty-state";
import { IdChip } from "../../components/id-chip";
import { AmountText } from "../../components/results/amount-text";
import { matchHref, reviewHref, type ReviewView } from "../../components/results/links";
import { ResultsHeader } from "../../components/results/results-header";
import { DecisionForm } from "../../components/review/decision-form";
import { MatchComparison } from "../../components/review/match-comparison";
import { StatusBadge } from "../../components/status-badge";
import { ui } from "../../components/ui";
import { abbreviateId } from "../../format/identifier";
import { t } from "../../i18n/t";
import { getAppContainer } from "../../server/composition";
import { getCurrentRun } from "../../server/pages/current-run";

export const metadata: Metadata = { title: t("review.title") };

const VIEW_STATUSES: Readonly<Record<ReviewView, readonly MatchStatus[]>> = {
  pending: ["Pending_Review"],
  reconciled: ["Auto_Reconciled", "Manually_Reconciled"],
};

interface PageProps {
  readonly searchParams: Promise<Readonly<Record<string, string | readonly string[] | undefined>>>;
}

function readView(raw: string | readonly string[] | undefined): ReviewView {
  return raw === "reconciled" ? "reconciled" : "pending";
}

function MatchListItem({ row, view, selectedId }: { readonly row: MatchRow; readonly view: ReviewView; readonly selectedId: string | undefined }) {
  const selected = row.matchId === selectedId;
  return (
    <li
      className={`flex flex-col gap-2 rounded-fb-md border bg-fb-surface p-3 shadow-sm ${selected ? "border-fb-ink ring-2 ring-fb-ink" : "border-fb-border"}`}
      data-match-id={row.matchId}
      {...(selected ? { "aria-current": "true" as const } : {})}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <StatusBadge kind="match" value={row.status} />
          <span className="text-sm font-medium">{t(`rule.${row.ruleId}`)}</span>
        </span>
        {selected ? (
          <span className="text-xs font-semibold text-fb-accent-strong" data-testid="selected-mark">
            {t("review.selectedMark")}
          </span>
        ) : (
          <Link
            prefetch={false}
            href={reviewHref(view, row.matchId)}
            scroll
            className={ui.link}
            aria-label={t("review.selectAria", { matchId: abbreviateId(row.matchId) })}
            data-testid="review-select"
          >
            {t("review.select")}
          </Link>
        )}
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <div className="flex gap-1">
          <dt className="text-fb-muted">{t("review.bank")}</dt>
          <dd>
            <AmountText amount={row.bankAmount} />
          </dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-fb-muted">{t("review.ledger")}</dt>
          <dd>
            <AmountText amount={row.ledgerAmount} />
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {row.amountDifference === undefined ? (
          <span />
        ) : (
          <p className="flex gap-1 text-xs">
            <span className="text-fb-muted">{t("table.col.amountDifference")}</span>
            <AmountText amount={row.amountDifference} />
          </p>
        )}
        <IdChip id={row.matchId} kind="match" />
      </div>
    </li>
  );
}

export default async function ReviewPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const view = readView(raw.view);
  const selectedId = typeof raw.match === "string" ? raw.match : undefined;

  const { sessionId, latestRunId } = await getCurrentRun();
  const empty = (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("review.title")} lead={t("review.lead")} />
      <RunEmptyState />
    </div>
  );
  if (sessionId === undefined || latestRunId === null) return empty;

  const scope = { sessionId, runId: latestRunId };
  const { useCases } = getAppContainer();
  const [listed, selected] = await Promise.all([
    useCases.listMatches({ ...scope, query: { statuses: [...VIEW_STATUSES[view]] } }),
    selectedId === undefined ? undefined : useCases.getMatchDetail({ ...scope, matchId: selectedId }),
  ]);
  if (!listed.ok) return empty;
  const rows = listed.value.page.rows;

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("review.title")} lead={t("review.lead")} run={listed.value.run} />

      <nav aria-label={t("review.filterLabel")}>
        <ul className="flex flex-wrap gap-2">
          {(["pending", "reconciled"] as const).map((option) => {
            const current = option === view;
            return (
              <li key={option}>
                <Link
                  prefetch={false}
                  href={reviewHref(option)}
                  aria-current={current ? "page" : undefined}
                  className={`inline-flex items-center rounded-full border px-3 py-1 text-sm ${current ? "border-fb-ink bg-fb-ink text-fb-on-ink" : "border-fb-border-strong bg-fb-surface"}`}
                  data-testid={`review-view-${option}`}
                >
                  {t(`review.view.${option}`)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section aria-labelledby="matches-title" className="flex flex-col gap-3">
          <h2 id="matches-title" className={ui.sectionTitle}>
            {t(`review.listTitle.${view}`)}
          </h2>
          {rows.length === 0 ? (
            <p className="text-fb-muted" data-testid="review-no-matches">
              {t(view === "pending" ? "review.noPending" : "review.noReconciled")}
            </p>
          ) : (
            <ul className="flex flex-col gap-3" aria-label={t(`review.listCaption.${view}`)}>
              {rows.map((row) => (
                <MatchListItem key={row.matchId} row={row} view={view} selectedId={selectedId} />
              ))}
            </ul>
          )}
        </section>

        <section id="decision" aria-labelledby="decision-title" className={`${ui.card} flex scroll-mt-4 flex-col gap-4`}>
          <h2 id="decision-title" className={ui.sectionTitle}>
            {t("review.selectedTitle")}
          </h2>
          {selectedId === undefined ? (
            <p className="text-fb-muted" data-testid="review-no-selection">
              {t("review.selectHint")}
            </p>
          ) : selected === undefined || !selected.ok ? (
            <p className="text-fb-muted" data-testid="review-match-gone">
              {t("review.matchGone")}
            </p>
          ) : (
            <>
              <dl className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <dt className="text-xs text-fb-muted">{t("match.status")}</dt>
                  <dd>
                    <StatusBadge kind="match" value={selected.value.status} />
                  </dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt className="text-xs text-fb-muted">{t("match.matchId")}</dt>
                  <dd>
                    <IdChip id={selected.value.matchId} kind="match" />
                  </dd>
                </div>
              </dl>
              <MatchComparison match={selected.value} />
              <p>
                <Link prefetch={false} href={matchHref(selected.value.matchId)} className={ui.link}>
                  {t("review.openDetail")}
                </Link>
              </p>
              {/* Keyed by Match ID: selecting another match starts a fresh form, without the previous outcome or pending submission. */}
              <DecisionForm
                key={selected.value.matchId}
                runId={selected.value.run.runId}
                matchId={selected.value.matchId}
                runVersion={selected.value.run.runVersion}
                allowedDecisions={selected.value.allowedDecisions}
              />
            </>
          )}
        </section>
      </div>
    </div>
  );
}
