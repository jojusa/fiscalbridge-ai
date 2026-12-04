// Side-by-side comparison of the bank and ledger movement of a match, for the
// manual review screen (FB-UX-01). Rows where the two sides disagree are marked
// with the text "Differs" (never color alone) and an amber tint, and the
// Amount_Difference and Date_Difference_Days the engine recorded are shown on
// the rows they belong to.
//
// Nothing is derived from money here: whether the amounts differ comes from the
// engine's `amountDifference` (absent when the currencies differ, which is
// shown as "Not comparable"), and the date gap from `dateDifferenceDays`. The
// remaining rows compare the displayed texts for equality. The component
// changes no state: approve, reject and reverse stay in the decision form.

import type { MatchDetailView, MovementDetail } from "@fiscalbridge/reconciliation-application";
import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import { Icon } from "../icons";
import { IdChip } from "../id-chip";
import { AmountText } from "../results/amount-text";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";

/** `info` rows are shown for context and are not part of the check (free text that the rules do not compare). */
type Verdict = "same" | "differs" | "notComparable" | "info";

interface Row {
  readonly key: string;
  readonly label: string;
  readonly bank: ReactNode;
  readonly ledger: ReactNode;
  readonly verdict: Verdict;
  /** Engine figure shown with the verdict (Amount_Difference, Date_Difference_Days). */
  readonly note?: ReactNode;
}

function text(value: string): ReactNode {
  return value === "" ? <span className="text-fb-muted">{t("match.emptyValue")}</span> : <span className="break-words">{value}</span>;
}

function verdictOf(equal: boolean): Verdict {
  return equal ? "same" : "differs";
}

function rowsOf(match: MatchDetailView): readonly Row[] {
  const { bank, ledger } = match;
  const sameCurrency = bank.signedAmount.money.currency === ledger.signedAmount.money.currency;
  const amountVerdict: Verdict =
    match.amountDifference === undefined ? "notComparable" : verdictOf(match.amountDifference.money.minorUnits === 0n);
  const dateVerdict: Verdict = match.dateDifferenceDays === undefined ? verdictOf(bank.date === ledger.date) : verdictOf(match.dateDifferenceDays === 0);
  return [
    {
      key: "date",
      label: t("match.field.date"),
      bank: <span className="font-mono">{bank.date}</span>,
      ledger: <span className="font-mono">{ledger.date}</span>,
      verdict: dateVerdict,
      ...(match.dateDifferenceDays === undefined || match.dateDifferenceDays === 0
        ? {}
        : { note: <span className="font-mono">{t("table.days", { days: match.dateDifferenceDays })}</span> }),
    },
    {
      key: "amount",
      label: t("match.field.amount"),
      bank: <AmountText amount={bank.signedAmount} />,
      ledger: <AmountText amount={ledger.signedAmount} />,
      verdict: amountVerdict,
      ...(match.amountDifference === undefined || amountVerdict === "same"
        ? {}
        : { note: <AmountText amount={match.amountDifference} /> }),
    },
    {
      key: "currency",
      label: t("match.field.currency"),
      bank: <span className="font-mono">{bank.signedAmount.money.currency}</span>,
      ledger: <span className="font-mono">{ledger.signedAmount.money.currency}</span>,
      verdict: verdictOf(sameCurrency),
    },
    { key: "direction", label: t("match.field.direction"), bank: t(`direction.${bank.direction}`), ledger: t(`direction.${ledger.direction}`), verdict: verdictOf(bank.direction === ledger.direction) },
    {
      key: "reference",
      label: t("match.field.originalReference"),
      bank: text(bank.originalReference),
      ledger: text(ledger.originalReference),
      verdict: verdictOf(bank.originalReference === ledger.originalReference),
    },
    {
      key: "normalizedReference",
      label: t("match.field.normalizedReference"),
      bank: <span className="font-mono">{bank.normalizedReference === "" ? t("match.emptyValue") : bank.normalizedReference}</span>,
      ledger: <span className="font-mono">{ledger.normalizedReference === "" ? t("match.emptyValue") : ledger.normalizedReference}</span>,
      verdict: verdictOf(bank.normalizedReference === ledger.normalizedReference),
    },
    {
      key: "description",
      label: t("match.field.description"),
      bank: text(bank.description),
      ledger: text(ledger.description),
      verdict: "info",
    },
  ];
}

function identityOf(movement: MovementDetail): ReactNode {
  return (
    <span className="flex flex-col gap-1">
      <IdChip id={movement.movementId} kind="movement" {...(movement.externalId === undefined || movement.externalId === "" ? {} : { display: movement.externalId })} />
      <span className="flex flex-wrap items-center gap-x-2 text-xs text-fb-muted">
        <span className="font-mono">{movement.accountScopeId}</span>
        <span>{t("review.compare.row", { row: movement.sourceRowNumber })}</span>
      </span>
    </span>
  );
}

function VerdictCell({ verdict, note }: { readonly verdict: Verdict; readonly note?: ReactNode }) {
  if (verdict === "info") return null;
  if (verdict === "same") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-fb-success">
        <Icon name="check" />
        {t("review.compare.same")}
      </span>
    );
  }
  if (verdict === "notComparable") {
    return <span className="text-xs font-medium text-fb-muted">{t("review.compare.notComparable")}</span>;
  }
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1 rounded-full border border-tone-amber-border bg-tone-amber-bg px-2 py-0.5 text-xs font-semibold text-tone-amber-fg" data-verdict="differs">
        <Icon name="delta" />
        {t("review.compare.differs")}
      </span>
      {note === undefined ? null : <span className="text-xs text-fb-muted">{note}</span>}
    </span>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 rounded-full border border-fb-border bg-fb-surface px-3 py-1 text-xs">
      <dt className="text-fb-muted">{label}</dt>
      <dd className="text-fb-text">{children}</dd>
    </div>
  );
}

export function MatchComparison({ match }: { readonly match: MatchDetailView }) {
  const rows = rowsOf(match);
  const differing = rows.filter((row) => row.verdict === "differs").length;
  return (
    <section aria-labelledby="comparison-title" className="flex flex-col gap-3" data-testid="match-comparison">
      <h3 id="comparison-title" className="font-display text-base font-semibold text-fb-ink">
        {t("review.compare.title")}
      </h3>

      <dl className="flex flex-wrap gap-2" aria-label={t("review.compare.evidence")}>
        <Fact label={t("evidence.ruleId")}>
          <span className="font-mono">{match.evidence.ruleId}</span>
        </Fact>
        <Fact label={t("evidence.confidenceLevel")}>{t(`confidence.${match.confidenceLevel}`)}</Fact>
        {match.referenceMatchKind === undefined ? null : <Fact label={t("match.referenceMatchKind")}>{t(`referenceMatchKind.${match.referenceMatchKind}`)}</Fact>}
        {match.amountDifference === undefined ? null : (
          <Fact label={t("evidence.amountDifference")}>
            <AmountText amount={match.amountDifference} />
          </Fact>
        )}
        {match.dateDifferenceDays === undefined ? null : (
          <Fact label={t("evidence.dateDifferenceDays")}>
            <span className="font-mono">{t("table.days", { days: match.dateDifferenceDays })}</span>
          </Fact>
        )}
      </dl>

      <p className="text-sm text-fb-muted" data-testid="comparison-summary">
        {differing === 0 ? t("review.compare.noDifferences") : differing === 1 ? t("review.compare.differenceOne") : t("review.compare.differenceCount", { count: differing })}
      </p>

      <TableScroll label={t("review.compare.title")}>
        <table className={ui.table} data-testid="comparison-table">
          <caption className="sr-only">{t("review.compare.caption")}</caption>
          <thead>
            <tr>
              <th scope="col" className={ui.thCompact}>
                {t("review.compare.field")}
              </th>
              <th scope="col" className={ui.thCompact}>
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="bank" />
                  {t("match.movement.bank")}
                </span>
              </th>
              <th scope="col" className={ui.thCompact}>
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="book" />
                  {t("match.movement.ledger")}
                </span>
              </th>
              <th scope="col" className={ui.thCompact}>
                {t("review.compare.check")}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className={`${ui.tdCompact} text-left text-xs font-medium text-fb-muted`}>
                {t("review.compare.identifier")}
              </th>
              <td className={ui.tdCompact}>{identityOf(match.bank)}</td>
              <td className={ui.tdCompact}>{identityOf(match.ledger)}</td>
              <td className={ui.tdCompact} />
            </tr>
            {rows.map((row) => (
              <tr key={row.key} data-compare-row={row.key} data-verdict={row.verdict} className={row.verdict === "differs" ? "bg-tone-amber-bg/40" : undefined}>
                <th scope="row" className={`${ui.tdCompact} text-left text-xs font-medium text-fb-muted`}>
                  {row.label}
                </th>
                <td className={`${ui.tdCompact} min-w-0`}>{row.bank}</td>
                <td className={`${ui.tdCompact} min-w-0`}>{row.ledger}</td>
                <td className={ui.tdCompact}>
                  <VerdictCell verdict={row.verdict} {...(row.note === undefined ? {} : { note: row.note })} />
                </td>
              </tr>
            ))}
            <tr>
              <th scope="row" className={`${ui.tdCompact} text-left text-xs font-medium text-fb-muted`}>
                {t("match.field.status")}
              </th>
              <td className={ui.tdCompact}>
                <StatusBadge kind="movement" value={match.bank.status} />
              </td>
              <td className={ui.tdCompact}>
                <StatusBadge kind="movement" value={match.ledger.status} />
              </td>
              <td className={ui.tdCompact} />
            </tr>
          </tbody>
        </table>
      </TableScroll>

      {match.anomalies.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold text-fb-muted">{t("match.anomaliesTitle")}</h4>
          <ul className="flex flex-wrap gap-2">
            {match.anomalies.map((anomaly) => (
              <li key={anomaly.anomalyId}>
                <StatusBadge kind="anomaly" value={anomaly.type} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
