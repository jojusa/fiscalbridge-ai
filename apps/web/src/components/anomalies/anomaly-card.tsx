// One anomaly of the anomaly center (FB-UX-01). Two kinds of content sit side by
// side and are labelled differently:
//
//  - "Engine evidence": the rule, confidence, differences and candidate count
//    the engine recorded, and the movements involved. These are facts.
//  - "AI explanation": shown only after a person asks for it (the Explain link
//    leads to the match detail; anomalies without a match are explained inline).
//    Its hypotheses are not confirmed and never change a match.
//
// Values come from the use case view and render as received (Requirement 1.5).
// The review priority is the fixed guide of anomaly-classification.ts.

import type { AnomalyRow } from "@fiscalbridge/reconciliation-application";
import Link from "next/link";
import type { ReactNode } from "react";
import { abbreviateId } from "../../format/identifier";
import { t } from "../../i18n/t";
import { ExplanationPanel } from "../explanation/explanation-panel";
import { Icon } from "../icons";
import { IdChip } from "../id-chip";
import { AmountText } from "../results/amount-text";
import { explainHref, matchHref } from "../results/links";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";
import { ANOMALY_CLASSES } from "./anomaly-classification";
import { PriorityChip } from "./priority-chip";

function EvidenceItem({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-xs text-fb-muted">{label}</dt>
      <dd className="text-right text-sm">{children}</dd>
    </div>
  );
}

export function AnomalyCard({ row, runId }: { readonly row: AnomalyRow; readonly runId: string }) {
  const titleId = `anomaly-${row.anomalyId}-title`;
  const evidenceId = `anomaly-${row.anomalyId}-evidence`;
  const movementsId = `anomaly-${row.anomalyId}-movements`;
  const [primaryMatch] = row.relatedMatchIds;
  const { priority } = ANOMALY_CLASSES[row.type];
  const shortId = abbreviateId(row.anomalyId);
  return (
    <article
      id={`anomaly-${row.anomalyId}`}
      aria-labelledby={titleId}
      className={`${ui.card} flex flex-col gap-4 ${priority === "critical" ? "border-l-4 border-l-fb-crimson" : ""}`}
      data-anomaly-id={row.anomalyId}
      data-priority={priority}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h3 id={titleId} className="flex flex-wrap items-center gap-2 font-semibold text-fb-ink">
            <StatusBadge kind="anomaly" value={row.type} />
            <PriorityChip priority={priority} />
          </h3>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-fb-muted">
            <span>{t("anomalies.idLabel")}</span>
            <IdChip id={row.anomalyId} kind="anomaly" />
          </p>
        </div>
        {primaryMatch === undefined ? (
          <p className="text-sm text-fb-muted" data-testid="no-related-match">
            {t("anomalies.noRelatedMatch")}
          </p>
        ) : (
          <Link
            prefetch={false}
            href={explainHref(primaryMatch, row.anomalyId)}
            className={ui.buttonPrimary}
            data-testid="explain-link"
            aria-label={t("anomalies.explainAria", { label: t(`anomalyType.${row.type}`), anomalyId: shortId })}
          >
            <Icon name="flask" />
            {t("anomalies.explain")}
          </Link>
        )}
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section aria-labelledby={evidenceId} className="flex flex-col gap-2 rounded-fb-md border border-tone-blue-border bg-tone-blue-bg/40 p-3" data-testid="anomaly-evidence">
          <h4 id={evidenceId} className="flex items-center gap-2 text-sm font-semibold text-tone-blue-fg">
            <Icon name="shield" />
            {t("anomalies.evidence.title")}
          </h4>
          <p className="text-xs text-fb-muted">{t("anomalies.evidence.hint")}</p>
          <dl className="flex flex-col gap-1.5">
            <EvidenceItem label={t("anomalies.evidence.rule")}>
              <span className="font-mono text-xs">{row.ruleId}</span>
            </EvidenceItem>
            <EvidenceItem label={t("anomalies.evidence.confidence")}>{t(`confidence.${row.confidenceLevel}`)}</EvidenceItem>
            {row.amountDifference === undefined ? null : (
              <EvidenceItem label={t("table.col.amountDifference")}>
                <AmountText amount={row.amountDifference} />
              </EvidenceItem>
            )}
            {row.dateDifferenceDays === undefined ? null : (
              <EvidenceItem label={t("table.col.dateDifference")}>
                <span className="font-mono">{t("table.days", { days: row.dateDifferenceDays })}</span>
              </EvidenceItem>
            )}
            {row.candidateTotal === undefined ? null : (
              <EvidenceItem label={t("anomalies.candidateTotal")}>
                <span className="font-mono">{row.candidateTotal}</span>
              </EvidenceItem>
            )}
          </dl>
          {row.relatedMatchIds.length === 0 ? null : (
            <div className="flex flex-col gap-1 border-t border-tone-blue-border pt-2">
              <h5 className="text-xs font-semibold text-fb-muted">{t("anomalies.relatedMatches")}</h5>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {row.relatedMatchIds.map((matchId, index) => (
                  <li key={matchId}>
                    <Link
                      prefetch={false}
                      href={matchHref(matchId)}
                      className={`${ui.link} text-sm`}
                      aria-label={t("table.matchNumberAria", { number: index + 1, matchId: abbreviateId(matchId) })}
                    >
                      {t("table.matchNumber", { number: index + 1 })}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section aria-labelledby={movementsId} className="flex min-w-0 flex-col gap-2">
          <h4 id={movementsId} className="text-sm font-semibold text-fb-ink">
            {t("anomalies.movements.title")}
          </h4>
          <TableScroll label={t("anomalies.movementsCaption", { anomalyId: shortId })}>
            <table className={ui.table}>
              <caption className="sr-only">{t("anomalies.movementsCaption", { anomalyId: shortId })}</caption>
              <thead>
                <tr>
                  <th scope="col" className={ui.thCompact}>
                    {t("table.col.source")}
                  </th>
                  <th scope="col" className={ui.thCompact}>
                    {t("table.col.id")}
                  </th>
                  <th scope="col" className={ui.thCompact}>
                    {t("table.col.date")}
                  </th>
                  <th scope="col" className={`${ui.thCompact} text-right`}>
                    {t("table.col.amount")}
                  </th>
                  <th scope="col" className={ui.thCompact}>
                    {t("table.col.status")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {row.movements.map((movement) => (
                  <tr key={movement.movementId}>
                    <td className={`${ui.tdCompact} whitespace-nowrap`}>
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Icon name={movement.source === "bank" ? "bank" : "book"} />
                        {t(`source.${movement.source}`)}
                      </span>
                    </td>
                    <td className={`${ui.tdCompact} whitespace-nowrap`}>
                      <IdChip id={movement.movementId} kind="movement" />
                    </td>
                    <td className={`${ui.tdCompact} font-mono whitespace-nowrap`}>{movement.date}</td>
                    <td className={`${ui.tdCompact} text-right`}>
                      <AmountText amount={movement.signedAmount} />
                    </td>
                    <td className={ui.tdCompact}>
                      <StatusBadge kind="movement" value={movement.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </section>
      </div>

      {/* Anomalies without a related Match (Unmatched_*, some Possible_Bank_Fee / Currency_Mismatch) are
          explained inline here, since there is no match detail screen to carry the explanation panel. */}
      {primaryMatch === undefined ? (
        <ExplanationPanel
          id={`explanation-${row.anomalyId}`}
          runId={runId}
          anomalies={[{ anomalyId: row.anomalyId, type: row.type }]}
          title={t("anomalies.explainInlineTitle", { anomalyId: shortId })}
          headingLevel={4}
        />
      ) : null}
    </article>
  );
}
