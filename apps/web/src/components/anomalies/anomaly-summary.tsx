// Overview band of the anomaly center (FB-UX-01): the number of anomalies in the
// run, how many have critical review priority and how they split into the
// three categories, plus a short guide to the difference between engine
// evidence and an AI explanation. Counts come from the use case's `typeCounts`;
// the classification is the fixed table in anomaly-classification.ts.

import { countBps, FULL_BPS, type AnomalyCountView } from "@fiscalbridge/reconciliation-application";
import { t } from "../../i18n/t";
import { Icon } from "../icons";
import { ANOMALY_CLASSES, CATEGORIES, CATEGORY_LABELS } from "./anomaly-classification";

function sum(counts: readonly AnomalyCountView[], keep: (entry: AnomalyCountView) => boolean): number {
  return counts.filter(keep).reduce((total, entry) => total + entry.count, 0);
}

function Tile({ label, hint, value, bps, critical = false }: { readonly label: string; readonly hint?: string; readonly value: number; readonly bps?: number; readonly critical?: boolean }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1 rounded-fb-md border bg-fb-surface p-4 ${critical && value > 0 ? "border-tone-crimson-border" : "border-fb-border"}`}>
      <dt className="flex items-center gap-1.5 text-sm font-medium text-fb-muted">
        {critical && value > 0 ? <Icon name="alert" className="text-fb-danger" /> : null}
        {label}
      </dt>
      <dd className="flex flex-col gap-1">
        <span className={`font-display text-3xl font-semibold tabular-nums ${critical && value > 0 ? "text-fb-danger" : "text-fb-ink"}`}>{value}</span>
        {bps === undefined ? null : (
          <svg viewBox={`0 0 ${String(FULL_BPS)} 8`} preserveAspectRatio="none" className="block h-1.5 w-full rounded-full bg-fb-slate-100" aria-hidden="true" focusable="false">
            <rect x="0" y="0" width={bps} height="8" className="fill-fb-ink" />
          </svg>
        )}
        {hint === undefined ? null : <span className="text-xs text-fb-muted">{hint}</span>}
      </dd>
    </div>
  );
}

export function AnomalySummary({ typeCounts }: { readonly typeCounts: readonly AnomalyCountView[] }) {
  const total = sum(typeCounts, () => true);
  const critical = sum(typeCounts, (entry) => ANOMALY_CLASSES[entry.type].priority === "critical");
  return (
    <section aria-labelledby="anomaly-overview-title" className="flex flex-col gap-3" data-testid="anomaly-summary">
      <h2 id="anomaly-overview-title" className="sr-only">
        {t("anomalies.summary.title")}
      </h2>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label={t("anomalies.summary.total")} value={total} />
        <Tile label={t("anomalies.summary.critical")} value={critical} critical />
        {CATEGORIES.map((category) => {
          const count = sum(typeCounts, (entry) => ANOMALY_CLASSES[entry.type].category === category);
          return <Tile key={category} label={t(CATEGORY_LABELS[category].label)} hint={t(CATEGORY_LABELS[category].hint)} value={count} bps={countBps(count, total)} />;
        })}
      </dl>
      <p className="text-xs text-fb-muted">{t("anomalies.priorityNote")}</p>
    </section>
  );
}

/** Guide to the two kinds of content on the anomaly screens, so evidence is not mistaken for a hypothesis. */
export function EvidenceGuide() {
  return (
    <aside aria-labelledby="evidence-guide-title" className="grid gap-3 rounded-fb-lg border border-fb-border bg-fb-surface p-4 sm:grid-cols-2" data-testid="evidence-guide">
      <h2 id="evidence-guide-title" className="sr-only">
        {t("anomalies.read.title")}
      </h2>
      <p className="flex items-start gap-2 rounded-fb-md border border-tone-blue-border bg-tone-blue-bg/40 p-3 text-sm text-tone-blue-fg">
        <Icon name="shield" className="mt-0.5 shrink-0" />
        <span>
          <strong className="font-semibold">{t("anomalies.read.evidenceLabel")}</strong> {t("anomalies.read.evidence")}
        </span>
      </p>
      <p className="flex items-start gap-2 rounded-fb-md border border-dashed border-tone-violet-border bg-tone-violet-bg/40 p-3 text-sm text-tone-violet-fg">
        <Icon name="flask" className="mt-0.5 shrink-0" />
        <span>
          <strong className="font-semibold">{t("anomalies.read.aiLabel")}</strong> {t("anomalies.read.ai")}
        </span>
      </p>
    </aside>
  );
}
