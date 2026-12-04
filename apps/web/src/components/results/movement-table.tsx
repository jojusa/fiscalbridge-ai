// Shared movement table (Requirement 11.6) of the dashboard, reconciled and
// pending screens. Renders one 50-row page of `listMovements` /
// `listPendingMovements` output exactly as returned: amounts are the
// precomputed decimal strings, Movement_Status, Anomaly_Types, active Match IDs
// and the freed-by-Reversal flag come from the view (Requirement 1.5).
//
// Compact rows (FB-UX-01): each row is one line. The identifier column shows
// the External_ID of the file, or a short Movement_ID, with a copy button for
// the full ID; reference and description are cut with an ellipsis and keep the
// full text in the `title` attribute (the match detail screen shows both whole).
// The full Movement_ID stays in `data-movement-id`, in the chip `title` and on
// the clipboard.
//
// Column headers are sort links (URL parameters `sortBy`, `sortDirection`,
// page reset to 1) with `aria-sort`. Imported text (reference, description,
// IDs) renders as React text, so it is always escaped (Requirement 17.5). On
// narrow screens the table scrolls inside its own region, so the page itself
// never scrolls horizontally (Requirement 11.12).

import type { MovementRow, MovementSortField, Page, SortDirection } from "@fiscalbridge/reconciliation-application";
import Link from "next/link";
import { movementLabel } from "../../format/identifier";
import { nextSort, tableHref, type ParamValues } from "../../forms/table-query";
import { t, type MessageKey } from "../../i18n/t";
import { Icon } from "../icons";
import { IdChip } from "../id-chip";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";
import { AmountText } from "./amount-text";
import { matchHref } from "./links";

export interface MovementTableProps {
  readonly basePath: string;
  readonly values: ParamValues;
  readonly page: Page<MovementRow>;
  readonly sortBy: MovementSortField;
  readonly sortDirection: SortDirection;
  readonly caption: string;
  /** Text shown when no movement matches. */
  readonly emptyText: string;
  /** Column headers are sort links (default true); false for fixed lists such as freed movements. */
  readonly sortable?: boolean;
  /** `data-testid` of the table (default `movement-table`). */
  readonly testId?: string;
}

interface Column {
  readonly labelKey: MessageKey;
  readonly sort?: MovementSortField;
  readonly align?: "end";
}

const COLUMNS: readonly Column[] = [
  { labelKey: "table.col.source", sort: "source" },
  { labelKey: "table.col.id" },
  { labelKey: "table.col.date", sort: "date" },
  { labelKey: "table.col.flow" },
  { labelKey: "table.col.amount", sort: "amount", align: "end" },
  { labelKey: "table.col.reference", sort: "reference" },
  { labelKey: "table.col.description", sort: "description" },
  { labelKey: "table.col.statusAnomalies", sort: "status" },
  { labelKey: "table.col.match" },
];

function ariaSort(column: Column, sortBy: MovementSortField, sortDirection: SortDirection): "ascending" | "descending" | undefined {
  if (column.sort === undefined || column.sort !== sortBy) return undefined;
  return sortDirection === "asc" ? "ascending" : "descending";
}

/** Cut text of one line; the whole text is in the `title` attribute. */
function Clipped({ text, widthClass }: { readonly text: string; readonly widthClass: string }) {
  if (text === "") return <span className="text-fb-muted">—</span>;
  return (
    <span className={`block truncate ${widthClass}`} title={text}>
      {text}
    </span>
  );
}

export function MovementTable(props: MovementTableProps) {
  const { basePath, values, page, sortBy, sortDirection, caption, emptyText, sortable = true, testId = "movement-table" } = props;
  const current = { sortBy, sortDirection };
  return (
    <TableScroll label={caption}>
      <table className={ui.table} data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => {
              const label = t(column.labelKey);
              const sorted = sortable ? ariaSort(column, sortBy, sortDirection) : undefined;
              const align = column.align === "end" ? "text-right" : "";
              if (column.sort === undefined || !sortable) {
                return (
                  <th key={column.labelKey} scope="col" className={`${ui.thCompact} ${align}`}>
                    {label}
                  </th>
                );
              }
              const target = nextSort(current, column.sort);
              const href = tableHref(basePath, values, { sortBy: target.sortBy, sortDirection: target.sortDirection, page: undefined });
              return (
                <th key={column.labelKey} scope="col" aria-sort={sorted} className={`${ui.thCompact} ${align}`}>
                  <Link prefetch={false} href={href} className="inline-flex items-center gap-1 rounded-fb-sm underline-offset-2 hover:underline">
                    {label}
                    <span aria-hidden="true">{sorted === "ascending" ? "▲" : sorted === "descending" ? "▼" : "↕"}</span>
                    <span className="sr-only">
                      {t(target.sortDirection === "asc" ? "table.sortAscending" : "table.sortDescending")}
                    </span>
                  </Link>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {page.rows.length === 0 ? (
            <tr>
              <td colSpan={COLUMNS.length} className={`${ui.td} text-fb-muted`}>
                {emptyText}
              </td>
            </tr>
          ) : (
            page.rows.map((row) => (
              <tr
                key={`${row.source}-${row.movementId}`}
                data-movement-id={row.movementId}
                data-freed={row.freedByReversal ? "true" : undefined}
                className={row.freedByReversal ? "bg-tone-violet-bg" : ui.rowHover}
              >
                <td className={`${ui.tdCompact} whitespace-nowrap`}>
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Icon name={row.source === "bank" ? "bank" : "book"} />
                    {t(`source.${row.source}`)}
                  </span>
                </td>
                <td className={`${ui.tdCompact} max-w-52 whitespace-nowrap`}>
                  <IdChip id={row.movementId} kind="movement" {...(row.externalId === undefined || row.externalId === "" ? {} : { display: row.externalId })} />
                </td>
                <td className={`${ui.tdCompact} font-mono whitespace-nowrap`}>{row.date}</td>
                <td className={`${ui.tdCompact} whitespace-nowrap`}>
                  <span className="inline-flex items-center text-fb-muted" title={t(`direction.${row.direction}`)}>
                    <Icon name={row.direction === "Inflow" ? "arrow-down" : "arrow-up"} />
                    <span className="sr-only">{t(`direction.${row.direction}`)}</span>
                  </span>
                </td>
                <td className={`${ui.tdCompact} text-right`}>
                  <AmountText amount={row.signedAmount} />
                </td>
                <td className={ui.tdCompact}>
                  <Clipped text={row.originalReference} widthClass="max-w-24" />
                </td>
                <td className={ui.tdCompact}>
                  <Clipped text={row.description} widthClass="max-w-32" />
                </td>
                <td className={ui.tdCompact}>
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <StatusBadge kind="movement" value={row.status} />
                    {row.anomalyTypes.length === 0 ? null : (
                      <ul className="flex gap-1" aria-label={t("table.col.anomalies")}>
                        {row.anomalyTypes.map((type) => (
                          <li key={type}>
                            <StatusBadge kind="anomaly" value={type} compact />
                          </li>
                        ))}
                      </ul>
                    )}
                    {row.freedByReversal ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-tone-violet-fg" data-testid="freed-by-reversal">
                        <Icon name="undo" />
                        {t("table.freedByReversal")}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className={ui.tdCompact}>
                  {row.activeMatchIds.length === 0 ? (
                    <span className="text-fb-muted">{t("table.none")}</span>
                  ) : (
                    <ul className="flex flex-wrap gap-x-3 gap-y-1">
                      {row.activeMatchIds.map((matchId, index) => (
                        <li key={matchId}>
                          <Link
                            prefetch={false}
                            href={matchHref(matchId)}
                            className={`${ui.link} whitespace-nowrap`}
                            aria-label={t("table.viewMatchAria", { number: index + 1, movementId: movementLabel(row) })}
                          >
                            {row.activeMatchIds.length === 1 ? t("table.viewMatch") : t("table.matchNumber", { number: index + 1 })}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableScroll>
  );
}
