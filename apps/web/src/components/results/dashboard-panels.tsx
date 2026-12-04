// Executive dashboard panels (Requirements 11.2, 11.3, 11.4; FB-UX-01): one
// card per currency with the exact figures, two compact charts and the anomaly
// counts, plus a compact per-date timeline, all rendered from `getDashboard`
// output.
//
// Every figure is a use case value: counts, the exact decimal strings of the
// totals, the reconciliation rate string ("66.7" or "N/A"), the timeline bar
// lengths in basis points and the donut and stacked-bar splits
// (`currencyIndicators`, Application_Layer). The splits are display
// approximations that are labelled as such; no amount is computed from money in
// a component (Requirement 1.5). Currencies are never combined: each card and
// each chart belongs to one currency.

import type { AmountSplit, CountSplit, CurrencyDashboard, CurrencyIndicators, CurrencyTimeline } from "@fiscalbridge/reconciliation-application";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatAmountForDisplay } from "../../format/amount";
import { t } from "../../i18n/t";
import { StatusBadge } from "../status-badge";
import { ui } from "../ui";
import { AmountText } from "./amount-text";
import { ColumnChart, DonutChart, StackedBar, type ColumnBar } from "./charts";

/** "1 movement" / "24 movements". */
export function movementCountLabel(count: number): string {
  return count === 1 ? t("dashboard.movementCountOne") : t("dashboard.movementCount", { count });
}

function Swatch({ tone }: { readonly tone: "reconciled" | "pending" }) {
  return <span aria-hidden="true" className={`inline-block size-3 shrink-0 rounded-full ${tone === "reconciled" ? "bg-fb-verdant" : "bg-fb-amber"}`} />;
}

interface KpiProps {
  readonly label: string;
  readonly tone?: "reconciled" | "pending";
  readonly children: ReactNode;
}

function Kpi({ label, tone, children }: KpiProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-fb-md border border-fb-border bg-fb-surface p-4">
      <dt className="flex items-center gap-2 text-sm font-medium text-fb-muted">
        {tone === undefined ? null : <Swatch tone={tone} />}
        {label}
      </dt>
      <dd className="flex min-w-0 flex-col gap-0.5">{children}</dd>
    </div>
  );
}

function CountChart({ figures, split }: { readonly figures: CurrencyDashboard; readonly split: CountSplit | undefined }) {
  const rate = figures.reconciliationRate === "N/A" ? undefined : t("dashboard.rateValue", { rate: figures.reconciliationRate });
  return (
    <section aria-labelledby={`count-chart-${figures.currency}`} className="flex flex-col gap-3" data-testid="count-chart">
      <div>
        <h4 id={`count-chart-${figures.currency}`} className="font-display text-base font-semibold text-fb-ink">
          {t("dashboard.chart.countTitle")}
        </h4>
        <p className={ui.hint}>{t("dashboard.chart.countHint")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-5">
        <DonutChart reconciledBps={split?.reconciledBps ?? 0} empty={split === undefined || split.total === 0}>
          <span className="font-display text-2xl font-semibold text-fb-ink" data-testid="reconciliation-rate">
            {rate ?? t("dashboard.rateNotApplicableShort")}
          </span>
          <span className="text-xs text-fb-muted">{t("dashboard.chart.rateCaption")}</span>
        </DonutChart>
        {split === undefined ? (
          <p className="text-sm text-fb-muted">{t("dashboard.chart.countUnavailable")}</p>
        ) : (
          <ul className="flex min-w-40 flex-1 flex-col gap-2 text-sm" aria-label={t("dashboard.chart.countLegend")}>
            <li className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <Swatch tone="reconciled" />
                {t("dashboard.chart.reconciled")}
              </span>
              <span className="font-mono font-semibold tabular-nums" data-testid="reconciled-count">
                {split.reconciled}
              </span>
            </li>
            <li className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <Swatch tone="pending" />
                {t("dashboard.chart.pending")}
              </span>
              <span className="font-mono font-semibold tabular-nums" data-testid="pending-count">
                {split.pending}
              </span>
            </li>
            <li className="border-t border-fb-border pt-2 text-xs text-fb-muted">{t("dashboard.chart.ofTotal", { total: split.total })}</li>
          </ul>
        )}
      </div>
    </section>
  );
}

function AmountChart({ figures, split }: { readonly figures: CurrencyDashboard; readonly split: AmountSplit | undefined }) {
  return (
    <section aria-labelledby={`amount-chart-${figures.currency}`} className="flex flex-col gap-3" data-testid="amount-chart">
      <div>
        <h4 id={`amount-chart-${figures.currency}`} className="font-display text-base font-semibold text-fb-ink">
          {t("dashboard.chart.amountTitle")}
        </h4>
        <p className={ui.hint}>{t("dashboard.chart.amountHint", { currency: figures.currency })}</p>
      </div>
      {split === undefined ? (
        <p className="text-sm text-fb-muted" data-testid="amount-chart-none">
          {t("dashboard.chart.amountNone")}
        </p>
      ) : (
        <>
          <StackedBar reconciledBps={split.reconciledBps} pendingBps={split.pendingBps} />
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="flex flex-col gap-0.5">
              <dt className="flex items-center gap-2 text-fb-muted">
                <Swatch tone="reconciled" />
                {t("dashboard.chart.reconciled")}
                <span className="font-mono font-semibold text-fb-success" data-testid="reconciled-share">
                  {t("dashboard.chart.share", { share: split.reconciledLabel })}
                </span>
              </dt>
              <dd>
                <AmountText amount={figures.reconciledAmount} />
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="flex items-center gap-2 text-fb-muted">
                <Swatch tone="pending" />
                {t("dashboard.chart.pending")}
                <span className="font-mono font-semibold text-fb-warning" data-testid="pending-share">
                  {t("dashboard.chart.share", { share: split.pendingLabel })}
                </span>
              </dt>
              <dd>
                <AmountText amount={figures.pendingAmount} />
              </dd>
            </div>
          </dl>
          <p className={ui.hint} data-testid="chart-approximation">
            {t("dashboard.chart.approximation")}
          </p>
        </>
      )}
    </section>
  );
}

/** One currency's card. `indicators` is `currencyIndicators(figures)`, computed by the page from the same snapshot. */
export function CurrencyCard({ figures, indicators }: { readonly figures: CurrencyDashboard; readonly indicators: CurrencyIndicators }) {
  const titleId = `currency-${figures.currency}-title`;
  return (
    <section aria-labelledby={titleId} className={`${ui.card} flex flex-col gap-5`} data-testid="currency-card" data-currency={figures.currency}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="flex items-center gap-3 font-display text-xl font-semibold text-fb-ink">
          <span className="rounded-fb-md bg-fb-ink px-2.5 py-1 font-mono text-sm tracking-wide text-fb-on-ink">{figures.currency}</span>
          {t("dashboard.card.overview")}
        </h3>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <dl className="grid content-start gap-3 sm:grid-cols-2">
            <Kpi label={t("dashboard.kpi.bank")}>
              <span className="flex items-baseline gap-1.5">
                <span className="font-display text-3xl font-semibold text-fb-ink" data-testid="bank-count">
                  {figures.bankCount}
                </span>
                <span className="text-sm text-fb-muted">{t(figures.bankCount === 1 ? "dashboard.unit.movement" : "dashboard.unit.movements")}</span>
              </span>
              <span className="text-xs text-fb-muted">{t("dashboard.total")}</span>
              <AmountText amount={figures.bankTotal} />
            </Kpi>
            <Kpi label={t("dashboard.kpi.ledger")}>
              <span className="flex items-baseline gap-1.5">
                <span className="font-display text-3xl font-semibold text-fb-ink" data-testid="ledger-count">
                  {figures.ledgerCount}
                </span>
                <span className="text-sm text-fb-muted">{t(figures.ledgerCount === 1 ? "dashboard.unit.movement" : "dashboard.unit.movements")}</span>
              </span>
              <span className="text-xs text-fb-muted">{t("dashboard.total")}</span>
              <AmountText amount={figures.ledgerTotal} />
            </Kpi>
            <Kpi label={t("dashboard.reconciledAmount")} tone="reconciled">
              <span className="text-lg font-medium text-fb-success" data-testid="reconciled-amount">
                <AmountText amount={figures.reconciledAmount} />
              </span>
              <span className="text-xs text-fb-muted">{t("dashboard.kpi.reconciledHint")}</span>
            </Kpi>
            <Kpi label={t("dashboard.pendingAmount")} tone="pending">
              <span className="text-lg font-medium text-fb-warning" data-testid="pending-amount">
                <AmountText amount={figures.pendingAmount} />
              </span>
              <span className="text-xs text-fb-muted">{t("dashboard.kpi.pendingHint")}</span>
            </Kpi>
          </dl>

          <div className="flex flex-1 flex-col gap-2 rounded-fb-md border border-fb-border bg-fb-surface p-4">
            <h4 className="font-display text-base font-semibold text-fb-ink">{t("dashboard.anomalyCounts")}</h4>
            <ul className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
              {figures.anomalyCounts.map((entry) => (
                <li key={entry.type} className="flex min-w-0 items-center justify-between gap-2" data-anomaly-type={entry.type}>
                  <Link
                    prefetch={false}
                    href={`/anomalies?${new URLSearchParams({ types: entry.type }).toString()}`}
                    className="min-w-0 rounded-fb-sm"
                    aria-label={t("dashboard.anomalyLinkAria", { label: t(`anomalyType.${entry.type}`), count: entry.count })}
                  >
                    <StatusBadge kind="anomaly" value={entry.type} />
                  </Link>
                  <span className={`font-mono text-sm tabular-nums ${entry.count === 0 ? "text-fb-muted" : "font-semibold"}`}>{entry.count}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="flex flex-col gap-6 rounded-fb-md border border-fb-border bg-fb-surface p-4">
          <CountChart figures={figures} split={indicators.count} />
          <hr className="border-fb-border" />
          <AmountChart figures={figures} split={indicators.amount} />
        </div>
      </div>
    </section>
  );
}

/** One currency's timeline: stacked columns per date and the exact figures in a compact table. */
export function TimelineTable({ timeline }: { readonly timeline: CurrencyTimeline }) {
  const { currency, points } = timeline;
  const first = points[0];
  const last = points.at(-1);
  const titleId = `timeline-${currency}-title`;
  const bars: ColumnBar[] = points.map((point) => ({
    key: point.date,
    title: t("dashboard.timeline.barTitle", {
      date: point.date,
      reconciled: formatAmountForDisplay(point.reconciled.decimal),
      reconciledCount: movementCountLabel(point.reconciledCount),
      pending: formatAmountForDisplay(point.pending.decimal),
      pendingCount: movementCountLabel(point.pendingCount),
      currency,
    }),
    reconciledBps: point.reconciledBarBps,
    pendingBps: point.pendingBarBps,
  }));
  return (
    <section aria-labelledby={titleId} className={`${ui.card} flex flex-col gap-3`} data-testid="timeline" data-currency={currency}>
      <h3 id={titleId} className="flex items-center gap-2 font-display text-lg font-semibold text-fb-ink">
        <span className="rounded-fb-md bg-fb-ink px-2 py-0.5 font-mono text-xs tracking-wide text-fb-on-ink">{currency}</span>
        {t("dashboard.timeline.panelTitle")}
      </h3>
      <ColumnChart bars={bars} />
      {first === undefined || last === undefined ? null : (
        <p className="flex flex-wrap justify-between gap-x-3 font-mono text-xs text-fb-muted">
          <span>{first.date}</span>
          <span className="font-body">{t(points.length === 1 ? "dashboard.timeline.rangeOne" : "dashboard.timeline.range", { count: points.length })}</span>
          <span>{last.date}</span>
        </p>
      )}
      <details className="group rounded-fb-md border border-fb-border">
        <summary className="cursor-pointer rounded-fb-md px-3 py-2 text-sm font-medium text-fb-text hover:bg-fb-slate-50">
          {t("dashboard.timeline.exactFigures")}
        </summary>
        <div
          className="relative max-h-72 overflow-auto border-t border-fb-border"
          role="region"
          aria-label={t("dashboard.timelineCaption", { currency })}
          tabIndex={0}
        >
          <table className={ui.table}>
            <caption className="sr-only">{t("dashboard.timelineCaption", { currency })}</caption>
            <thead className="sticky top-0">
              <tr>
                <th scope="col" className={ui.thCompact}>
                  {t("table.col.date")}
                </th>
                <th scope="col" className={`${ui.thCompact} text-right`}>
                  {t("dashboard.timelineReconciled")}
                </th>
                <th scope="col" className={`${ui.thCompact} text-right`}>
                  {t("dashboard.timelinePending")}
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.date}>
                  <th scope="row" className={`${ui.tdCompact} font-mono font-normal whitespace-nowrap`}>
                    {point.date}
                  </th>
                  <td className={`${ui.tdCompact} text-right`}>
                    <AmountText amount={point.reconciled} showCurrency={false} />
                    <span className="ml-2 text-xs text-fb-muted">{movementCountLabel(point.reconciledCount)}</span>
                  </td>
                  <td className={`${ui.tdCompact} text-right`}>
                    <AmountText amount={point.pending} showCurrency={false} />
                    <span className="ml-2 text-xs text-fb-muted">{movementCountLabel(point.pendingCount)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export function TimelineLegend() {
  return (
    <ul className="flex flex-wrap gap-4 text-sm text-fb-muted" aria-label={t("dashboard.timelineLegend")}>
      <li className="flex items-center gap-2">
        <Swatch tone="reconciled" />
        {t("dashboard.timelineReconciled")}
      </li>
      <li className="flex items-center gap-2">
        <Swatch tone="pending" />
        {t("dashboard.timelinePending")}
      </li>
    </ul>
  );
}
