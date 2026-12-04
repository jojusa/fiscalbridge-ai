/**
 * Chart indicators of the executive dashboard (Requirement 1.5, FB-UX-01).
 *
 * The web screens draw a donut (bank movement COUNT, reconciled against pending)
 * and a stacked bar (bank AMOUNT of one currency, reconciled against pending).
 * The lengths of those segments are computed here, so React components do no
 * Money arithmetic: they render the values below as received.
 *
 * Chart lengths are approximations by design: whole basis points (0.01 %),
 * rounded down for the reconciled share, so a chart never overstates how much
 * is reconciled. The exact figures are always printed next to the chart, and
 * nothing here feeds any other calculation or any export.
 *
 * Money rules (financial invariant 1): the amount split divides bigint Minor_Units
 * (exact), refuses two different currencies or scales (`undefined`, no value,
 * the CURRENCY_MISMATCH rule) and converts only the resulting 0-10,000 ratio to
 * a number. No amount is ever held in a JavaScript number. Pure functions: no
 * clock, randomness or I/O.
 */
import { BAR_FULL_BPS, type AmountView, type CurrencyDashboard } from "./query-results.js";

/** A full bar or ring, in basis points. Same scale as the timeline bars of `getDashboard`. */
export const FULL_BPS = BAR_FULL_BPS;

export interface CountSplit {
  readonly reconciled: number;
  readonly pending: number;
  readonly total: number;
  /** Reconciled share in basis points, rounded down. */
  readonly reconciledBps: number;
  readonly pendingBps: number;
}

/**
 * Reconciled (Auto or Manually Reconciled) and pending (Pending Review or
 * Unmatched) BANK movement counts, the definition the engine uses for its
 * reconciliation rate and the dashboard timeline. `undefined` when the
 * per-status counts do not add up to the bank count, so a chart is never
 * drawn from inconsistent inputs.
 */
export function countSplit(figures: Pick<CurrencyDashboard, "bankCount" | "bankByStatus">): CountSplit | undefined {
  let reconciled = 0;
  let pending = 0;
  for (const entry of figures.bankByStatus) {
    if (entry.status === "Auto_Reconciled" || entry.status === "Manually_Reconciled") reconciled += entry.count;
    else pending += entry.count;
  }
  const total = reconciled + pending;
  if (total !== figures.bankCount) return undefined;
  const reconciledBps = total === 0 ? 0 : Math.floor((reconciled * FULL_BPS) / total);
  return { reconciled, pending, total, reconciledBps, pendingBps: total === 0 ? 0 : FULL_BPS - reconciledBps };
}

export interface AmountSplit {
  readonly reconciledBps: number;
  readonly pendingBps: number;
  /** Percentage text of the reconciled share, two decimals ("66.67"), or "<0.01". */
  readonly reconciledLabel: string;
  /** Percentage text of the pending share (the complement of the reconciled share). */
  readonly pendingLabel: string;
}

/**
 * Reconciled and pending bank amounts of one currency as a share of their sum.
 * `undefined` for different currencies or scales, for a negative input and for
 * a zero total (nothing to split).
 */
export function amountSplit(reconciled: AmountView, pending: AmountView): AmountSplit | undefined {
  const a = reconciled.money;
  const b = pending.money;
  if (a.currency !== b.currency || a.scale !== b.scale) return undefined;
  if (a.minorUnits < 0n || b.minorUnits < 0n) return undefined;
  const total = a.minorUnits + b.minorUnits;
  if (total === 0n) return undefined;
  // The quotient is at most FULL_BPS, so the conversion is exact; it is a bar length, never an amount.
  const reconciledBps = Number((a.minorUnits * BigInt(FULL_BPS)) / total);
  const pendingBps = FULL_BPS - reconciledBps;
  return {
    reconciledBps,
    pendingBps,
    reconciledLabel: a.minorUnits > 0n && reconciledBps === 0 ? "<0.01" : formatBps(reconciledBps),
    pendingLabel: b.minorUnits > 0n && pendingBps === 0 ? "<0.01" : formatBps(pendingBps),
  };
}

/** Basis points as a percentage with two decimals, with integer arithmetic only: 6667 → "66.67". */
export function formatBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0");
  return `${String(whole)}.${fraction}`;
}

/** Share of `part` in `whole` for small integer counts, in basis points rounded down; 0 when `whole` is 0. */
export function countBps(part: number, whole: number): number {
  return whole <= 0 ? 0 : Math.floor((part * FULL_BPS) / whole);
}

/** Both chart splits of one currency card. Each is `undefined` when its inputs cannot be split. */
export interface CurrencyIndicators {
  readonly count: CountSplit | undefined;
  readonly amount: AmountSplit | undefined;
}

/**
 * The chart indicators of one `CurrencyDashboard` entry, from the same snapshot
 * the figures come from, so a card never mixes figures and charts of two states.
 * Reads the entry and changes nothing.
 */
export function currencyIndicators(figures: CurrencyDashboard): CurrencyIndicators {
  return { count: countSplit(figures), amount: amountSplit(figures.reconciledAmount, figures.pendingAmount) };
}
