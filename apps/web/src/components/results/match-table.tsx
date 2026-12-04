// Match list (reconciled transactions screen): one 50-row page of
// `listMatches` output with rule, confidence, status, both movements' dates
// and amounts, the Amount_Difference and Date_Difference_Days from the
// Evidence, and a link to the match detail. Values are rendered as returned
// (Requirement 1.5). IDs are shown in their short form with a copy button for
// the full value (FB-UX-01); the match detail screen shows them whole.

import type { MatchRow, Page } from "@fiscalbridge/reconciliation-application";
import Link from "next/link";
import { abbreviateId } from "../../format/identifier";
import { t } from "../../i18n/t";
import { IdChip } from "../id-chip";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";
import { AmountText } from "./amount-text";
import { matchHref } from "./links";

export interface MatchTableProps {
  readonly page: Page<MatchRow>;
  readonly caption: string;
  readonly emptyText: string;
}

export function MatchTable({ page, caption, emptyText }: MatchTableProps) {
  return (
    <TableScroll label={caption}>
      <table className={ui.table} data-testid="match-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={ui.thCompact}>
              {t("table.col.match")}
            </th>
            <th scope="col" className={ui.thCompact}>
              {t("table.col.rule")}
            </th>
            <th scope="col" className={ui.thCompact}>
              {t("table.col.status")}
            </th>
            <th scope="col" className={ui.thCompact}>
              {t("table.col.bank")}
            </th>
            <th scope="col" className={ui.thCompact}>
              {t("table.col.ledger")}
            </th>
            <th scope="col" className={`${ui.thCompact} text-right`}>
              {t("table.col.amountDifference")}
            </th>
            <th scope="col" className={`${ui.thCompact} text-right`}>
              {t("table.col.dateDifference")}
            </th>
          </tr>
        </thead>
        <tbody>
          {page.rows.length === 0 ? (
            <tr>
              <td colSpan={7} className={`${ui.td} text-fb-muted`}>
                {emptyText}
              </td>
            </tr>
          ) : (
            page.rows.map((row) => (
              <tr key={row.matchId} data-match-id={row.matchId} className={ui.rowHover}>
                <td className={`${ui.tdCompact} whitespace-nowrap`}>
                  <Link
                    prefetch={false}
                    href={matchHref(row.matchId)}
                    className={ui.link}
                    aria-label={t("table.viewMatchId", { matchId: abbreviateId(row.matchId) })}
                  >
                    {t("table.viewMatch")}
                  </Link>
                  <span className="block">
                    <IdChip id={row.matchId} kind="match" />
                  </span>
                </td>
                <td className={ui.tdCompact}>
                  <span className="block font-medium whitespace-nowrap">{t(`rule.${row.ruleId}`)}</span>
                  <span className="block text-xs whitespace-nowrap text-fb-muted">{t(`confidence.${row.confidenceLevel}`)}</span>
                </td>
                <td className={ui.tdCompact}>
                  <StatusBadge kind="match" value={row.status} />
                </td>
                <td className={ui.tdCompact}>
                  <span className="flex items-center gap-3 whitespace-nowrap">
                    <span className="font-mono">{row.bankDate}</span>
                    <AmountText amount={row.bankAmount} />
                  </span>
                  <IdChip id={row.bankMovementId} kind="movement" />
                </td>
                <td className={ui.tdCompact}>
                  <span className="flex items-center gap-3 whitespace-nowrap">
                    <span className="font-mono">{row.ledgerDate}</span>
                    <AmountText amount={row.ledgerAmount} />
                  </span>
                  <IdChip id={row.ledgerMovementId} kind="movement" />
                </td>
                <td className={`${ui.tdCompact} text-right`}>
                  {row.amountDifference === undefined ? <span className="text-fb-muted">{t("table.none")}</span> : <AmountText amount={row.amountDifference} />}
                </td>
                <td className={`${ui.tdCompact} text-right font-mono whitespace-nowrap`}>
                  {row.dateDifferenceDays === undefined ? <span className="text-fb-muted">{t("table.none")}</span> : t("table.days", { days: row.dateDifferenceDays })}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableScroll>
  );
}
