// Visual identity of every Match_Status, Movement_Status and Anomaly_Type
// (Requirement 11.7): a distinct tone, a distinct icon and a text label within
// each set, so status is never conveyed by color alone.
//
// This is presentation only. Statuses arrive from Application_Layer outputs; no
// status is derived here (Requirement 1.5).

import type { AnomalyType, ExplanationSource, MatchStatus, MovementStatus } from "@fiscalbridge/financial-contracts";
import type { Tone } from "../design/tokens";
import type { MessageKey } from "../i18n/t";
import type { IconName } from "./icons";

export interface StatusVisual {
  readonly tone: Tone;
  readonly icon: IconName;
  readonly labelKey: MessageKey;
}

export const MATCH_STATUS_VISUALS: Readonly<Record<MatchStatus, StatusVisual>> = {
  Auto_Reconciled: { tone: "verdant", icon: "check-double", labelKey: "matchStatus.Auto_Reconciled" },
  Pending_Review: { tone: "amber", icon: "clock", labelKey: "matchStatus.Pending_Review" },
  Manually_Reconciled: { tone: "teal", icon: "user-check", labelKey: "matchStatus.Manually_Reconciled" },
  Rejected: { tone: "crimson", icon: "x-circle", labelKey: "matchStatus.Rejected" },
  Superseded: { tone: "slate", icon: "layers", labelKey: "matchStatus.Superseded" },
  Reversed: { tone: "violet", icon: "undo", labelKey: "matchStatus.Reversed" },
};

export const MOVEMENT_STATUS_VISUALS: Readonly<Record<MovementStatus, StatusVisual>> = {
  Auto_Reconciled: { tone: "verdant", icon: "check-double", labelKey: "movementStatus.Auto_Reconciled" },
  Manually_Reconciled: { tone: "teal", icon: "user-check", labelKey: "movementStatus.Manually_Reconciled" },
  Pending_Review: { tone: "amber", icon: "clock", labelKey: "movementStatus.Pending_Review" },
  Unmatched: { tone: "indigo", icon: "circle-dashed", labelKey: "movementStatus.Unmatched" },
};

export const ANOMALY_TYPE_VISUALS: Readonly<Record<AnomalyType, StatusVisual>> = {
  Amount_Difference: { tone: "amber", icon: "delta", labelKey: "anomalyType.Amount_Difference" },
  Ambiguous_Match: { tone: "violet", icon: "question", labelKey: "anomalyType.Ambiguous_Match" },
  Potential_Duplicate: { tone: "orange", icon: "copy", labelKey: "anomalyType.Potential_Duplicate" },
  Reference_Collision: { tone: "crimson", icon: "hash", labelKey: "anomalyType.Reference_Collision" },
  Currency_Mismatch: { tone: "blue", icon: "exchange", labelKey: "anomalyType.Currency_Mismatch" },
  Possible_Bank_Fee: { tone: "teal", icon: "receipt", labelKey: "anomalyType.Possible_Bank_Fee" },
  Unmatched_Bank_Movement: { tone: "slate", icon: "bank", labelKey: "anomalyType.Unmatched_Bank_Movement" },
  Unmatched_Ledger_Movement: { tone: "indigo", icon: "book", labelKey: "anomalyType.Unmatched_Ledger_Movement" },
};

/** Explanation_Source labels of Requirement 10.12 ("AI-generated", "Simulated AI (mock provider)", "Deterministic"). */
export const EXPLANATION_SOURCE_VISUALS: Readonly<Record<ExplanationSource, StatusVisual>> = {
  AI: { tone: "blue", icon: "sparkle", labelKey: "explanationSource.AI" },
  Simulated_AI: { tone: "violet", icon: "flask", labelKey: "explanationSource.Simulated_AI" },
  Deterministic: { tone: "slate", icon: "list-check", labelKey: "explanationSource.Deterministic" },
};

/**
 * Tailwind classes per tone. Written out in full so Tailwind's source scan
 * generates them (class names must not be assembled at run time).
 */
export const TONE_CLASSES: Readonly<Record<Tone, string>> = {
  verdant: "bg-tone-verdant-bg text-tone-verdant-fg border-tone-verdant-border",
  teal: "bg-tone-teal-bg text-tone-teal-fg border-tone-teal-border",
  amber: "bg-tone-amber-bg text-tone-amber-fg border-tone-amber-border",
  crimson: "bg-tone-crimson-bg text-tone-crimson-fg border-tone-crimson-border",
  slate: "bg-tone-slate-bg text-tone-slate-fg border-tone-slate-border",
  violet: "bg-tone-violet-bg text-tone-violet-fg border-tone-violet-border",
  orange: "bg-tone-orange-bg text-tone-orange-fg border-tone-orange-border",
  blue: "bg-tone-blue-bg text-tone-blue-fg border-tone-blue-border",
  indigo: "bg-tone-indigo-bg text-tone-indigo-fg border-tone-indigo-border",
};
