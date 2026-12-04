// First / previous / next / last links of a 50-row result table (Requirement
// 11.6). Page numbers come from the use case view; links keep every other URL
// parameter. A page that is not available renders as a disabled, non-link
// control, so the layout does not jump.

import Link from "next/link";
import { tableHref, type ParamValues } from "../../forms/table-query";
import { t } from "../../i18n/t";

export interface PaginationProps {
  readonly basePath: string;
  readonly values: ParamValues;
  /** URL parameter holding the page of this table (`page` or `matchPage`). */
  readonly param: string;
  readonly page: number;
  readonly totalPages: number;
  readonly totalRows: number;
  /** Rows per page; enables the "Showing x to y of z" text. */
  readonly pageSize?: number;
  /** Accessible name of the navigation landmark (unique per screen). */
  readonly label: string;
}

const BUTTON = "inline-flex items-center justify-center rounded-fb-md border border-fb-border-strong bg-fb-surface px-3 py-1.5 text-sm font-medium text-fb-text";

export function Pagination({ basePath, values, param, page, totalPages, totalRows, pageSize, label }: PaginationProps) {
  const hasPrevious = page > 1 && totalPages > 0;
  const hasNext = page < totalPages;
  // Page 1 is the default, so its links omit the parameter.
  const hrefFor = (target: number): string => tableHref(basePath, values, { [param]: target <= 1 ? undefined : String(target) });
  const control = (enabled: boolean, target: number, text: string, rel?: "prev" | "next") =>
    enabled ? (
      <Link prefetch={false} href={hrefFor(target)} className={`${BUTTON} hover:bg-fb-slate-100`} {...(rel === undefined ? {} : { rel })}>
        {text}
      </Link>
    ) : (
      <span className={`${BUTTON} pointer-events-none opacity-50`} aria-disabled="true">
        {text}
      </span>
    );
  const from = pageSize === undefined || totalRows === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = pageSize === undefined ? 0 : Math.min(page * pageSize, totalRows);
  const showRange = pageSize !== undefined && totalRows > 0 && page <= totalPages;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      <p className="flex flex-wrap items-center gap-x-3 text-sm text-fb-muted">
        <span data-testid={`${param}-indicator`}>{totalPages === 0 ? t("table.pageNone") : t("table.pageIndicator", { page, totalPages, totalRows })}</span>
        {showRange ? <span>{t("table.pageRange", { from, to, total: totalRows })}</span> : null}
      </p>
      <div className="flex flex-wrap gap-2">
        {control(hasPrevious, 1, t("table.first"))}
        {control(hasPrevious, page - 1, t("table.previous"), "prev")}
        {control(hasNext, page + 1, t("table.next"), "next")}
        {control(hasNext, totalPages, t("table.last"))}
      </div>
    </nav>
  );
}
