// Classification of the anomaly center (FB-UX-01).
//
// A fixed, documented table by Anomaly_Type: a category to group related
// anomalies and a review priority to order the work. It is a reading aid for the
// reviewer. The engine does not score anomalies, nothing here is stored or
// exported, and no match, amount or status ever depends on it. Red (the
// `crimson` tone) is reserved for the `critical` priority, as approved by the
// owner.

import type { AnomalyType } from "@fiscalbridge/financial-contracts";
import type { MessageKey } from "../../i18n/t";

export type AnomalyCategory = "matchUncertainty" | "valueDifference" | "unmatched";
export type ReviewPriority = "critical" | "high" | "medium" | "low";

export interface AnomalyClass {
  readonly category: AnomalyCategory;
  readonly priority: ReviewPriority;
}

export const ANOMALY_CLASSES: Readonly<Record<AnomalyType, AnomalyClass>> = {
  Reference_Collision: { category: "matchUncertainty", priority: "critical" },
  Potential_Duplicate: { category: "matchUncertainty", priority: "high" },
  Ambiguous_Match: { category: "matchUncertainty", priority: "high" },
  Currency_Mismatch: { category: "valueDifference", priority: "high" },
  Amount_Difference: { category: "valueDifference", priority: "medium" },
  Possible_Bank_Fee: { category: "valueDifference", priority: "low" },
  Unmatched_Bank_Movement: { category: "unmatched", priority: "medium" },
  Unmatched_Ledger_Movement: { category: "unmatched", priority: "medium" },
};

export const CATEGORIES: readonly AnomalyCategory[] = ["matchUncertainty", "valueDifference", "unmatched"];

/** Lower rank = reviewed first. */
export const PRIORITY_RANK: Readonly<Record<ReviewPriority, number>> = { critical: 0, high: 1, medium: 2, low: 3 };

export const CATEGORY_LABELS: Readonly<Record<AnomalyCategory, { readonly label: MessageKey; readonly hint: MessageKey }>> = {
  matchUncertainty: { label: "anomalies.category.matchUncertainty", hint: "anomalies.category.matchUncertainty.hint" },
  valueDifference: { label: "anomalies.category.valueDifference", hint: "anomalies.category.valueDifference.hint" },
  unmatched: { label: "anomalies.category.unmatched", hint: "anomalies.category.unmatched.hint" },
};

export const PRIORITY_LABELS: Readonly<Record<ReviewPriority, MessageKey>> = {
  critical: "anomalies.priority.critical",
  high: "anomalies.priority.high",
  medium: "anomalies.priority.medium",
  low: "anomalies.priority.low",
};

/** Orders anomaly types by priority, then by their contract order (`index`). */
export function compareTypes(a: AnomalyType, b: AnomalyType, contractOrder: readonly AnomalyType[]): number {
  const byPriority = PRIORITY_RANK[ANOMALY_CLASSES[a].priority] - PRIORITY_RANK[ANOMALY_CLASSES[b].priority];
  return byPriority !== 0 ? byPriority : contractOrder.indexOf(a) - contractOrder.indexOf(b);
}
