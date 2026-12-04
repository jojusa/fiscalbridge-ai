// Match detail (Requirements 9.4, 10.12, 11.1, 1.5, 17.5): one Match of the
// session's latest run with its summary, both movements, the recorded
// Evidence, the related anomalies, the decision history and an explanation
// panel. A missing match, or one of another Demo_Session, shows the same
// not-found state (no existence leak). Decisions are made on the review
// screen; this screen links there. All imported text renders escaped.

import type { MatchDecisionKind } from "@fiscalbridge/reconciliation-application";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "../../../components/empty-state";
import { IdChip } from "../../../components/id-chip";
import { EvidenceList } from "../../../components/match/evidence-list";
import { MovementDetailCard } from "../../../components/match/movement-detail-card";
import { ExplanationPanel } from "../../../components/explanation/explanation-panel";
import { decodePathParam, reviewHref } from "../../../components/results/links";
import { ResultsHeader } from "../../../components/results/results-header";
import { StatusBadge } from "../../../components/status-badge";
import { TableScroll } from "../../../components/table-scroll";
import { ui } from "../../../components/ui";
import { t } from "../../../i18n/t";
import { getAppContainer } from "../../../server/composition";
import { getCurrentRun } from "../../../server/pages/current-run";

export const metadata: Metadata = { title: t("match.title") };

/** Characters of the actor hash shown inline; the full hash is in the row's title attribute. */
const ACTOR_PREFIX_LENGTH = 12;

interface PageProps {
  readonly params: Promise<{ readonly matchId: string }>;
  readonly searchParams: Promise<Readonly<Record<string, string | readonly string[] | undefined>>>;
}

/** Review link target for the decisions a status allows: reconciled matches use the reverse view. */
function reviewLink(allowed: readonly MatchDecisionKind[], matchId: string): { readonly href: string; readonly label: string } | undefined {
  if (allowed.includes("approve")) return { href: reviewHref("pending", matchId), label: t("match.reviewLink.approve") };
  if (allowed.includes("reverse")) return { href: reviewHref("reconciled", matchId), label: t("match.reviewLink.reverse") };
  return undefined;
}

function NotFound() {
  return (
    <div className="flex flex-col gap-6">
      <ResultsHeader title={t("match.title")} lead={t("match.lead")} />
      <EmptyState
        icon="circle-dashed"
        title={t("match.notFound.title")}
        description={t("match.notFound.description")}
        actions={
          <>
            <Link href="/review" className={ui.buttonSecondary}>
              {t("match.notFound.review")}
            </Link>
            <Link href="/anomalies" className={ui.buttonSecondary}>
              {t("match.notFound.anomalies")}
            </Link>
          </>
        }
      />
    </div>
  );
}

export default async function MatchDetailPage({ params, searchParams }: PageProps) {
  const matchId = decodePathParam((await params).matchId);
  const anomalyParam = (await searchParams).anomaly;
  const initialAnomalyId = typeof anomalyParam === "string" ? anomalyParam : undefined;

  const { sessionId, latestRunId } = await getCurrentRun();
  if (sessionId === undefined || latestRunId === null) return <NotFound />;

  const detail = await getAppContainer().useCases.getMatchDetail({ sessionId, runId: latestRunId, matchId });
  if (!detail.ok) return <NotFound />;
  const match = detail.value;
  const link = reviewLink(match.allowedDecisions, match.matchId);

  return (
    <div className="flex flex-col gap-8">
      <ResultsHeader title={t("match.title")} lead={t("match.lead")} run={match.run} />

      <section aria-labelledby="summary-title" className={`${ui.card} flex flex-col gap-3`}>
        <h2 id="summary-title" className={ui.sectionTitle}>
          {t("match.summaryTitle")}
        </h2>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("match.matchId")}</dt>
            <dd>
              <IdChip id={match.matchId} kind="match" full />
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("match.rule")}</dt>
            <dd>{t(`rule.${match.ruleId}`)}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("match.confidence")}</dt>
            <dd>{t(`confidence.${match.confidenceLevel}`)}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("match.status")}</dt>
            <dd>
              <StatusBadge kind="match" value={match.status} />
            </dd>
          </div>
          {match.supersededBy === undefined ? null : (
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-fb-muted">{t("match.supersededBy")}</dt>
              <dd className="font-mono text-sm break-all">{match.supersededBy}</dd>
            </div>
          )}
          {match.referenceMatchKind === undefined ? null : (
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-fb-muted">{t("match.referenceMatchKind")}</dt>
              <dd>{t(`referenceMatchKind.${match.referenceMatchKind}`)}</dd>
            </div>
          )}
        </dl>
      </section>

      <section aria-labelledby="movements-title" className="flex flex-col gap-4">
        <h2 id="movements-title" className={ui.sectionTitle}>
          {t("match.movementsTitle")}
        </h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <MovementDetailCard movement={match.bank} titleKey="match.movement.bank" titleId="movement-bank-title" />
          <MovementDetailCard movement={match.ledger} titleKey="match.movement.ledger" titleId="movement-ledger-title" />
        </div>
      </section>

      <section aria-labelledby="evidence-title" className={`${ui.card} flex flex-col gap-3`}>
        <h2 id="evidence-title" className={ui.sectionTitle}>
          {t("match.evidenceTitle")}
        </h2>
        <p className={ui.hint}>{t("match.evidenceHint")}</p>
        <EvidenceList evidence={match.evidence} {...(match.amountDifference === undefined ? {} : { amountDifference: match.amountDifference })} />
      </section>

      <section aria-labelledby="anomalies-title" className="flex flex-col gap-3">
        <h2 id="anomalies-title" className={ui.sectionTitle}>
          {t("match.anomaliesTitle")}
        </h2>
        {match.anomalies.length === 0 ? (
          <p className="text-fb-muted" data-testid="match-no-anomalies">
            {t("match.noAnomalies")}
          </p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {match.anomalies.map((anomaly) => (
              <li key={anomaly.anomalyId} className="flex items-center gap-2" data-anomaly-id={anomaly.anomalyId}>
                <StatusBadge kind="anomaly" value={anomaly.type} />
                <span className="font-mono text-xs break-all text-fb-muted">{anomaly.anomalyId}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ExplanationPanel
        id="explanation"
        runId={match.run.runId}
        anomalies={match.anomalies}
        {...(initialAnomalyId === undefined ? {} : { initialAnomalyId })}
      />

      <section aria-labelledby="decisions-title" className="flex flex-col gap-3">
        <h2 id="decisions-title" className={ui.sectionTitle}>
          {t("match.decisionsTitle")}
        </h2>
        {match.decisions.length === 0 ? (
          <p className="text-fb-muted" data-testid="match-no-decisions">
            {t("match.noDecisions")}
          </p>
        ) : (
          <TableScroll label={t("match.decisionsCaption")}>
            <table className={ui.table} data-testid="decision-history">
              <caption className="sr-only">{t("match.decisionsCaption")}</caption>
              <thead>
                <tr>
                  <th scope="col" className={ui.th}>
                    {t("match.col.when")}
                  </th>
                  <th scope="col" className={ui.th}>
                    {t("match.col.decision")}
                  </th>
                  <th scope="col" className={ui.th}>
                    {t("match.col.reason")}
                  </th>
                  <th scope="col" className={ui.th}>
                    {t("match.col.actor")}
                  </th>
                  <th scope="col" className={`${ui.th} text-right`}>
                    {t("match.col.versions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {match.decisions.map((decision, index) => (
                  <tr key={`${decision.kind}-${String(decision.runVersion)}-${String(index)}`}>
                    <td className={`${ui.td} font-mono whitespace-nowrap`}>{decision.timestamp}</td>
                    <td className={ui.td}>{t(`decisionKind.${decision.kind}`)}</td>
                    <td className={`${ui.td} max-w-80 break-words whitespace-pre-line`}>{decision.reason}</td>
                    <td className={`${ui.td} font-mono text-xs`} title={decision.actor}>
                      {decision.actor.slice(0, ACTOR_PREFIX_LENGTH)}
                    </td>
                    <td className={`${ui.td} text-right font-mono`}>
                      {t("match.versionChange", { from: decision.expectedRunVersion, to: decision.runVersion })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>

      <section aria-labelledby="actions-title" className="flex flex-col gap-3">
        <h2 id="actions-title" className={ui.sectionTitle}>
          {t("match.actionsTitle")}
        </h2>
        {link === undefined ? (
          <p className="text-fb-muted" data-testid="match-no-actions">
            {t("match.noActions")}
          </p>
        ) : (
          <>
            <p className={ui.hint}>{t("match.actionsHint")}</p>
            <Link href={link.href} className={`${ui.buttonPrimary} self-start`} data-testid="match-review-link">
              {link.label}
            </Link>
          </>
        )}
      </section>
    </div>
  );
}
