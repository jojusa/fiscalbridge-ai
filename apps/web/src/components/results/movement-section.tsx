// Filters, inline query errors, the movement table and its pagination, as one
// section of a result screen (Requirement 11.6).

import { ANOMALY_TYPES, type MovementStatus, type ValidationIssue } from "@fiscalbridge/financial-contracts";
import type { MovementRow, MovementSortField, Page, SortDirection } from "@fiscalbridge/reconciliation-application";
import { tableHref, valuesOutside, type ParamField, type ParamValues } from "../../forms/table-query";
import { t } from "../../i18n/t";
import { StatusBadge } from "../status-badge";
import { ui } from "../ui";
import { MovementFilters } from "./movement-filters";
import { MovementTable } from "./movement-table";
import { Pagination } from "./pagination";
import { QueryIssues } from "./query-issues";

export interface MovementSectionProps {
  readonly basePath: string;
  /** URL values of the whole screen. */
  readonly values: ParamValues;
  /** Parameters owned by the movement table. */
  readonly fields: readonly ParamField[];
  /** The page to render, or the URL issues that prevented the query. */
  readonly result:
    | { readonly ok: true; readonly page: Page<MovementRow>; readonly sortBy: MovementSortField; readonly sortDirection: SortDirection }
    | { readonly ok: false; readonly issues: readonly ValidationIssue[] };
  readonly statusOptions?: readonly MovementStatus[];
  readonly currencies: readonly string[];
  readonly title: string;
  readonly caption: string;
  readonly emptyText: string;
  readonly idPrefix: string;
}

export function MovementSection(props: MovementSectionProps) {
  const { basePath, values, fields, result, statusOptions, currencies, title, caption, emptyText, idPrefix } = props;
  const preserved = valuesOutside(values, fields);
  const titleId = `${idPrefix}-title`;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className={ui.sectionTitle}>
        {title}
      </h2>
      <MovementFilters
        basePath={basePath}
        values={values}
        preserved={preserved}
        currencies={currencies}
        idPrefix={idPrefix}
        {...(statusOptions === undefined ? {} : { statusOptions })}
      />
      {result.ok ? (
        <>
          <details className="rounded-fb-md border border-fb-border bg-fb-surface">
            <summary className="cursor-pointer rounded-fb-md px-3 py-2 text-sm font-medium text-fb-text hover:bg-fb-slate-50">{t("table.anomalyLegend")}</summary>
            <div className="flex flex-col gap-2 border-t border-fb-border p-3">
              <p className={ui.hint}>{t("table.anomalyLegendHint")}</p>
              <ul className="flex flex-wrap gap-2">
                {ANOMALY_TYPES.map((type) => (
                  <li key={type}>
                    <StatusBadge kind="anomaly" value={type} />
                  </li>
                ))}
              </ul>
            </div>
          </details>
          <MovementTable
            basePath={basePath}
            values={values}
            page={result.page}
            sortBy={result.sortBy}
            sortDirection={result.sortDirection}
            caption={caption}
            emptyText={emptyText}
          />
          <Pagination
            basePath={basePath}
            values={values}
            param="page"
            page={result.page.page}
            totalPages={result.page.totalPages}
            totalRows={result.page.totalRows}
            pageSize={result.page.pageSize}
            label={t("table.paginationLabel", { table: title })}
          />
        </>
      ) : (
        <QueryIssues issues={result.issues} clearHref={tableHref(basePath, preserved)} />
      )}
    </section>
  );
}
