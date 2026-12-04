// Review priority label of an anomaly type (see anomaly-classification.ts):
// text, and an icon for the critical level, so the level never depends on
// color. Red is used only for `critical`.

import { t } from "../../i18n/t";
import { Icon } from "../icons";
import { PRIORITY_LABELS, type ReviewPriority } from "./anomaly-classification";

const CLASSES: Readonly<Record<ReviewPriority, string>> = {
  critical: "border-tone-crimson-border bg-tone-crimson-bg text-tone-crimson-fg",
  high: "border-tone-indigo-border bg-tone-indigo-bg text-tone-indigo-fg",
  medium: "border-tone-slate-border bg-tone-slate-bg text-tone-slate-fg",
  low: "border-fb-border bg-fb-surface text-fb-muted",
};

export function PriorityChip({ priority }: { readonly priority: ReviewPriority }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${CLASSES[priority]}`}
      data-priority={priority}
    >
      {priority === "critical" ? <Icon name="alert" className="shrink-0" /> : null}
      {t(PRIORITY_LABELS[priority])}
    </span>
  );
}
