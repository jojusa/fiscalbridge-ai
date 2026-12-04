// One movement of a match with every stored value (Requirement 9.4), for the
// match detail screen. Imported text (references, description, original CSV
// cells) renders as React text, so it is escaped and never interpreted as
// markup (Requirement 17.5). Values come from the use case view; the component
// derives nothing (Requirement 1.5).

import type { MovementDetail } from "@fiscalbridge/reconciliation-application";
import { t, type MessageKey } from "../../i18n/t";
import { IdChip } from "../id-chip";
import { AmountText } from "../results/amount-text";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";

export interface MovementDetailCardProps {
  readonly movement: MovementDetail;
  /** Side label ("Bank movement" / "Ledger movement"). */
  readonly titleKey: MessageKey;
  readonly titleId: string;
}

function Row({ label, children, mono = false }: { readonly label: string; readonly children: React.ReactNode; readonly mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 py-1">
      <dt className="text-xs text-fb-muted">{label}</dt>
      <dd className={`break-words ${mono ? "font-mono text-sm" : ""}`}>{children}</dd>
    </div>
  );
}

export function MovementDetailCard({ movement, titleKey, titleId }: MovementDetailCardProps) {
  const originalEntries = Object.entries(movement.originalValues);
  return (
    <article aria-labelledby={titleId} className={`${ui.card} flex flex-col gap-3`} data-testid={`movement-${movement.source}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="font-display text-lg font-semibold text-fb-ink">
          {t(titleKey)}
        </h3>
        <StatusBadge kind="movement" value={movement.status} />
      </header>
      <dl className="grid gap-x-6 sm:grid-cols-2">
        <Row label={t("match.field.movementId")}>
          <IdChip id={movement.movementId} kind="movement" full />
        </Row>
        {movement.externalId === undefined ? null : (
          <Row label={t("match.field.externalId")} mono>
            {movement.externalId}
          </Row>
        )}
        <Row label={t("match.field.accountScopeId")} mono>
          {movement.accountScopeId}
        </Row>
        <Row label={t("match.field.date")} mono>
          {movement.date}
        </Row>
        <Row label={t("match.field.amount")}>
          <AmountText amount={movement.signedAmount} />
        </Row>
        <Row label={t("match.field.direction")}>{t(`direction.${movement.direction}`)}</Row>
        <Row label={t("match.field.currency")} mono>
          {movement.signedAmount.money.currency}
        </Row>
        <Row label={t("match.field.originalAmountText")} mono>
          {movement.originalAmountText}
        </Row>
        <Row label={t("match.field.originalReference")}>{movement.originalReference === "" ? t("match.emptyValue") : movement.originalReference}</Row>
        <Row label={t("match.field.normalizedReference")} mono>
          {movement.normalizedReference === "" ? t("match.emptyValue") : movement.normalizedReference}
        </Row>
        <Row label={t("match.field.description")}>{movement.description === "" ? t("match.emptyValue") : movement.description}</Row>
      </dl>

      {originalEntries.length === 0 ? null : (
        <details className="rounded-fb-md border border-fb-border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fb-text">
            {t("match.originalValues", { row: movement.sourceRowNumber })}
          </summary>
          <TableScroll label={t("match.originalValues", { row: movement.sourceRowNumber })} className="border-0">
            <table className={ui.table}>
              <caption className="sr-only">{t("match.originalValues", { row: movement.sourceRowNumber })}</caption>
              <tbody>
                {originalEntries.map(([column, value]) => (
                  <tr key={column}>
                    <th scope="row" className={`${ui.td} font-mono text-xs break-all`}>
                      {column}
                    </th>
                    <td className={`${ui.td} font-mono text-xs break-all`}>{value === "" ? t("match.emptyValue") : value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </details>
      )}
    </article>
  );
}
