// Evidence of a match or anomaly rendered as a structured key/value list
// (Requirement 9.4). Every value is text: no raw HTML, no derivation. The
// `comparedFields` map (strings, booleans or null) holds the exact values the
// engine compared, including the original and normalized references.

import type { Evidence } from "@fiscalbridge/financial-contracts";
import type { AmountView } from "@fiscalbridge/reconciliation-application";
import { t } from "../../i18n/t";
import { AmountText } from "../results/amount-text";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";

export interface EvidenceListProps {
  readonly evidence: Evidence;
  /** Amount_Difference as a display view (present only when both movements share a currency). */
  readonly amountDifference?: AmountView;
}

function comparedValue(value: string | boolean | null): string {
  if (value === null) return t("value.null");
  if (typeof value === "boolean") return value ? t("value.true") : t("value.false");
  return value;
}

export function EvidenceList({ evidence, amountDifference }: EvidenceListProps) {
  const compared = Object.entries(evidence.comparedFields);
  return (
    <div className="flex flex-col gap-4" data-testid="evidence">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fb-muted">{t("evidence.ruleId")}</dt>
          <dd className="font-mono text-sm">{evidence.ruleId}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fb-muted">{t("evidence.ruleVersion")}</dt>
          <dd className="font-mono text-sm">{evidence.ruleVersion}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fb-muted">{t("evidence.confidenceLevel")}</dt>
          <dd>{t(`confidence.${evidence.confidenceLevel}`)}</dd>
        </div>
        {amountDifference === undefined ? null : (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("evidence.amountDifference")}</dt>
            <dd>
              <AmountText amount={amountDifference} />
            </dd>
          </div>
        )}
        {evidence.dateDifferenceDays === undefined ? null : (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("evidence.dateDifferenceDays")}</dt>
            <dd className="font-mono text-sm">{t("table.days", { days: evidence.dateDifferenceDays })}</dd>
          </div>
        )}
        {evidence.candidateTotal === undefined ? null : (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fb-muted">{t("evidence.candidateTotal")}</dt>
            <dd className="font-mono text-sm">{evidence.candidateTotal}</dd>
          </div>
        )}
      </dl>

      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-semibold text-fb-muted">{t("evidence.movementIds")}</h4>
        <ul className="flex flex-col gap-0.5">
          {evidence.movementIds.map((id) => (
            <li key={id} className="font-mono text-xs break-all">
              {id}
            </li>
          ))}
        </ul>
      </div>

      {evidence.candidateMovementIds === undefined || evidence.candidateMovementIds.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-semibold text-fb-muted">{t("evidence.candidateMovementIds")}</h4>
          <ul className="flex flex-col gap-0.5">
            {evidence.candidateMovementIds.map((id) => (
              <li key={id} className="font-mono text-xs break-all">
                {id}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <h4 className="text-xs font-semibold text-fb-muted">{t("evidence.comparedFields")}</h4>
        {compared.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("evidence.noComparedFields")}</p>
        ) : (
          <TableScroll label={t("evidence.comparedFields")}>
            <table className={ui.table}>
              <caption className="sr-only">{t("evidence.comparedFields")}</caption>
              <tbody>
                {compared.map(([field, value]) => (
                  <tr key={field}>
                    <th scope="row" className={`${ui.td} font-mono text-xs break-all`}>
                      {field}
                    </th>
                    <td className={`${ui.td} font-mono text-xs break-all`}>{comparedValue(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </div>
    </div>
  );
}
