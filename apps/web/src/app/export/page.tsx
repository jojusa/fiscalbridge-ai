// Export (Requirements 13.1, 13.3, 13.4, 14.6, 11.1): download the latest run
// as CSV or JSON with every decision applied, a description of the columns and
// the spreadsheet-safety note, and the "Delete my data" action. Downloads are
// plain links to the export endpoint; file names come from the Run ID and a
// fixed suffix only.

import { exportFileName } from "@fiscalbridge/reconciliation-application";
import { EXPORT_COLUMNS, type ExportColumn } from "@fiscalbridge/reconciliation-importers";
import type { Metadata } from "next";
import { RunEmptyState } from "../../components/empty-state";
import { DeleteDataButton } from "../../components/delete-data-button";
import { exportHref } from "../../components/results/links";
import { ResultsHeader } from "../../components/results/results-header";
import { ui } from "../../components/ui";
import { t, type MessageKey } from "../../i18n/t";
import { getCurrentRun } from "../../server/pages/current-run";

export const metadata: Metadata = { title: t("export.title") };

function columnMessageKey(column: ExportColumn): MessageKey {
  return `export.column.${column}` as MessageKey;
}

export default async function ExportPage() {
  const { sessionId, latestRunId } = await getCurrentRun();
  const header = <ResultsHeader title={t("export.title")} lead={t("export.lead")} />;

  if (sessionId === undefined || latestRunId === null) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <RunEmptyState />
        <section aria-labelledby="delete-title" className="flex flex-col gap-3">
          <h2 id="delete-title" className={ui.sectionTitle}>
            {t("deleteData.title")}
          </h2>
          <DeleteDataButton />
        </section>
      </div>
    );
  }

  const csvFile = exportFileName(latestRunId, "csv");
  const jsonFile = exportFileName(latestRunId, "json");

  return (
    <div className="flex flex-col gap-8">
      {header}

      <section aria-labelledby="downloads-title" className="flex flex-col gap-4">
        <h2 id="downloads-title" className={ui.sectionTitle}>
          {t("export.downloadsTitle")}
        </h2>
        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="flex flex-col gap-1">
            <a href={exportHref(latestRunId, "csv")} download={csvFile} className={`${ui.buttonPrimary} self-start`} data-testid="export-csv">
              {t("export.csv")}
            </a>
            <p className={ui.hint}>{t("export.csvHint", { file: csvFile })}</p>
          </div>
          <div className="flex flex-col gap-1">
            <a href={exportHref(latestRunId, "json")} download={jsonFile} className={`${ui.buttonSecondary} self-start`} data-testid="export-json">
              {t("export.json")}
            </a>
            <p className={ui.hint}>{t("export.jsonHint", { file: jsonFile })}</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="columns-title" className="flex flex-col gap-3">
        <h2 id="columns-title" className={ui.sectionTitle}>
          {t("export.columnsTitle")}
        </h2>
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <caption className="sr-only">{t("export.columnsCaption")}</caption>
            <thead>
              <tr>
                <th scope="col" className={ui.th}>
                  {t("export.col.name")}
                </th>
                <th scope="col" className={ui.th}>
                  {t("export.col.meaning")}
                </th>
              </tr>
            </thead>
            <tbody>
              {EXPORT_COLUMNS.map((column) => (
                <tr key={column}>
                  <th scope="row" className={`${ui.td} font-mono text-xs break-all`}>
                    {column}
                  </th>
                  <td className={ui.td}>{t(columnMessageKey(column))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="safety-title" className="flex flex-col gap-2">
        <h2 id="safety-title" className={ui.sectionTitle}>
          {t("export.safetyTitle")}
        </h2>
        <p className={ui.lead}>{t("export.safety")}</p>
        <p className={ui.lead}>{t("export.safetyAmounts")}</p>
      </section>

      <section aria-labelledby="delete-title" className="flex flex-col gap-3">
        <h2 id="delete-title" className={ui.sectionTitle}>
          {t("deleteData.title")}
        </h2>
        <DeleteDataButton />
      </section>
    </div>
  );
}
