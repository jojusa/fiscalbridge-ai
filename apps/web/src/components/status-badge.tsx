// Status and anomaly badge (Requirement 11.7): distinct color, icon and text
// label. The label is real text, so the status is never conveyed by color alone.
// The badge renders the status it receives; it derives nothing (Requirement 1.5).
// It also labels an Explanation_Source (Requirement 10.12).

import type { AnomalyType, ExplanationSource, MatchStatus, MovementStatus } from "@fiscalbridge/financial-contracts";
import { t } from "../i18n/t";
import { Icon } from "./icons";
import {
  ANOMALY_TYPE_VISUALS,
  EXPLANATION_SOURCE_VISUALS,
  MATCH_STATUS_VISUALS,
  MOVEMENT_STATUS_VISUALS,
  TONE_CLASSES,
  type StatusVisual,
} from "./status-visuals";

export type StatusBadgeProps = (
  | { readonly kind: "match"; readonly value: MatchStatus }
  | { readonly kind: "movement"; readonly value: MovementStatus }
  | { readonly kind: "anomaly"; readonly value: AnomalyType }
  | { readonly kind: "explanation"; readonly value: ExplanationSource }
) & {
  /**
   * Icon-only form for dense tables: the label stays as visually hidden text and
   * as a tooltip, and the icon is distinct per value. Use it only where the full
   * label is available nearby (a legend, the detail screen).
   */
  readonly compact?: boolean;
};

function visualFor(props: StatusBadgeProps): StatusVisual {
  switch (props.kind) {
    case "match":
      return MATCH_STATUS_VISUALS[props.value];
    case "movement":
      return MOVEMENT_STATUS_VISUALS[props.value];
    case "anomaly":
      return ANOMALY_TYPE_VISUALS[props.value];
    case "explanation":
      return EXPLANATION_SOURCE_VISUALS[props.value];
  }
}

export function StatusBadge(props: StatusBadgeProps) {
  const visual = visualFor(props);
  if (props.compact === true) {
    return (
      <span
        className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full border ${TONE_CLASSES[visual.tone]}`}
        title={t(visual.labelKey)}
        data-status-kind={props.kind}
        data-status={props.value}
      >
        <Icon name={visual.icon} />
        <span className="sr-only">{t(visual.labelKey)}</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_CLASSES[visual.tone]}`}
      data-status-kind={props.kind}
      data-status={props.value}
    >
      <Icon name={visual.icon} className="shrink-0" />
      <span>{t(visual.labelKey)}</span>
    </span>
  );
}
