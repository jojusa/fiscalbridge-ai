// Import_Result of one upload (Requirements 5.7, 5.10, 5.12): row counts,
// DUPLICATE_ROW warnings and the Row_Error table. Original values render as
// escaped text only (Requirement 17.5); nothing is computed here beyond
// choosing how many rows to show.

import type { ImportResult } from "@fiscalbridge/financial-contracts";
import { codeMessage, t } from "../../i18n/t";
import { ui } from "../ui";

/** Row_Errors shown in the table; the count of the rest is stated below it. */
export const MAX_ROW_ERRORS_SHOWN = 100;
/** Row numbers listed per warning. */
const MAX_WARNING_ROWS_SHOWN = 20;

export interface ImportResultSummaryProps {
  readonly importId: string;
  readonly created: boolean;
  readonly result: ImportResult;
}

export function ImportResultSummary({ importId, created, result }: ImportResultSummaryProps) {
  const shownErrors = result.rowErrors.slice(0, MAX_ROW_ERRORS_SHOWN);
  return (
    <section aria-labelledby="import-result-title" className={`${ui.card} flex flex-col gap-4`} data-testid="import-result">
      <h2 id="import-result-title" className={ui.sectionTitle}>
        {t("import.result.title")}
      </h2>
      <p role="status" className="text-sm text-fb-muted">
        {created ? t("import.result.created") : t("import.result.reused")}
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-fb-md bg-fb-slate-50 p-3">
          <dt className="text-xs text-fb-muted">{t("import.result.total")}</dt>
          <dd className="fb-amount text-xl font-semibold" data-testid="import-total">
            {result.totalRows}
          </dd>
        </div>
        <div className="rounded-fb-md bg-tone-verdant-bg p-3 text-tone-verdant-fg">
          <dt className="text-xs">{t("import.result.accepted")}</dt>
          <dd className="fb-amount text-xl font-semibold" data-testid="import-accepted">
            {result.acceptedRows}
          </dd>
        </div>
        <div className="rounded-fb-md bg-tone-crimson-bg p-3 text-tone-crimson-fg">
          <dt className="text-xs">{t("import.result.rejected")}</dt>
          <dd className="fb-amount text-xl font-semibold" data-testid="import-rejected">
            {result.rejectedRows}
          </dd>
        </div>
        <div className="rounded-fb-md bg-fb-slate-50 p-3">
          <dt className="text-xs text-fb-muted">{t("import.result.account")}</dt>
          <dd className="font-mono text-sm font-semibold break-all">{result.accountScopeId}</dd>
        </div>
      </dl>
      <p className="text-xs text-fb-muted">
        {t("import.result.importId")} <span className="font-mono break-all">{importId}</span>
      </p>

      {result.warnings.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold text-fb-ink">{t("import.result.warnings")}</h3>
          <ul className="flex flex-col gap-2">
            {result.warnings.map((warning, index) => {
              const rows = warning.rowNumbers.slice(0, MAX_WARNING_ROWS_SHOWN).join(", ");
              const more = warning.rowNumbers.length - MAX_WARNING_ROWS_SHOWN;
              return (
                <li
                  key={`${warning.code}-${String(index)}`}
                  className="rounded-fb-md border border-tone-amber-border bg-tone-amber-bg px-3 py-2 text-sm text-tone-amber-fg"
                >
                  <span className="font-semibold">{warning.code}</span>
                  {": "}
                  {codeMessage(warning.code)} {t("import.result.warningRows", { rows })}
                  {more > 0 ? ` ${t("import.result.moreRows", { count: more })}` : ""}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold text-fb-ink">{t("import.result.rowErrors")}</h3>
        {result.rowErrors.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("import.result.noRowErrors")}</p>
        ) : (
          <>
            <div className={ui.tableWrap}>
              <table className={ui.table} data-testid="row-errors">
                <caption className="sr-only">{t("import.result.rowErrors")}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={ui.th}>
                      {t("import.result.col.row")}
                    </th>
                    <th scope="col" className={ui.th}>
                      {t("import.result.col.column")}
                    </th>
                    <th scope="col" className={ui.th}>
                      {t("import.result.col.code")}
                    </th>
                    <th scope="col" className={ui.th}>
                      {t("import.result.col.originalValue")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shownErrors.map((rowError, index) => (
                    <tr key={`${String(rowError.rowNumber)}-${rowError.column ?? ""}-${rowError.code}-${String(index)}`}>
                      <td className={`${ui.td} fb-amount`}>{rowError.rowNumber}</td>
                      <td className={`${ui.td} break-all`}>{rowError.column ?? t("import.result.noColumn")}</td>
                      <td className={ui.td}>
                        <span className="font-mono text-xs font-semibold">{rowError.code}</span>
                        <span className="block text-fb-muted">{codeMessage(rowError.code)}</span>
                      </td>
                      <td className={`${ui.td} font-mono text-xs break-all whitespace-pre-wrap`}>{rowError.originalValue ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {result.rowErrors.length > shownErrors.length ? (
              <p className="text-sm text-fb-muted">
                {t("import.result.rowErrorsTruncated", { shown: shownErrors.length, total: result.rowErrors.length })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
