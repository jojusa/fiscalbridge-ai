// Compact SVG charts of the executive dashboard (FB-UX-01). No chart library:
// each chart is a few SVG shapes whose lengths are the basis-point values
// prepared by the Application_Layer (`currencyIndicators` for the donut and the
// stacked bar, `getDashboard` for the timeline). The SVG is decorative
// (`aria-hidden`); the legend and tables next to it carry every exact figure as
// text, so no information depends on color or on the drawing. Chart lengths are
// display approximations and feed nothing else.
//
// Colors follow the owner-approved palette: emerald (`verdant`) for
// reconciled, amber for pending. Red is not used here.

import { FULL_BPS } from "@fiscalbridge/reconciliation-application";
import type { ReactNode } from "react";

const DONUT_SIZE = 140;
const DONUT_CENTER = DONUT_SIZE / 2;
const DONUT_RADIUS = 54;
const DONUT_STROKE = 16;

export interface DonutChartProps {
  /** Reconciled share of the ring, 0 to 10,000 basis points. */
  readonly reconciledBps: number;
  /** True when there is nothing to split (an empty gray ring is drawn). */
  readonly empty?: boolean;
  /** Content of the ring's center (the reconciliation rate). */
  readonly children: ReactNode;
}

/** Ring with a reconciled arc over an amber base. The arc starts at 12 o'clock and runs clockwise. */
export function DonutChart({ reconciledBps, empty = false, children }: DonutChartProps) {
  const arc = Math.min(Math.max(reconciledBps, 0), FULL_BPS);
  const ring = { cx: DONUT_CENTER, cy: DONUT_CENTER, r: DONUT_RADIUS, fill: "none", strokeWidth: DONUT_STROKE, pathLength: FULL_BPS } as const;
  return (
    <div className="relative size-36 shrink-0" data-chart="donut" data-reconciled-bps={empty ? undefined : arc}>
      <svg viewBox={`0 0 ${String(DONUT_SIZE)} ${String(DONUT_SIZE)}`} className="size-full -rotate-90" aria-hidden="true" focusable="false">
        {empty ? (
          <circle {...ring} className="stroke-fb-slate-100" />
        ) : (
          <>
            <circle {...ring} className={arc === FULL_BPS ? "stroke-fb-verdant" : "stroke-fb-amber"} />
            {arc > 0 && arc < FULL_BPS ? <circle {...ring} strokeDasharray={`${String(arc)} ${String(FULL_BPS - arc)}`} className="stroke-fb-verdant" /> : null}
          </>
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export interface StackedBarProps {
  readonly reconciledBps: number;
  readonly pendingBps: number;
}

/** Horizontal bar of one total: the reconciled share in emerald, the pending share in amber. */
export function StackedBar({ reconciledBps, pendingBps }: StackedBarProps) {
  return (
    <div className="h-3 w-full overflow-hidden rounded-full bg-fb-slate-100" data-chart="stacked-bar" data-reconciled-bps={reconciledBps}>
      <svg viewBox={`0 0 ${String(FULL_BPS)} 12`} preserveAspectRatio="none" className="block h-full w-full" aria-hidden="true" focusable="false">
        <rect x="0" y="0" width={reconciledBps} height="12" className="fill-fb-verdant" />
        <rect x={reconciledBps} y="0" width={pendingBps} height="12" className="fill-fb-amber" />
        {reconciledBps > 0 && pendingBps > 0 ? (
          <line x1={reconciledBps} y1="0" x2={reconciledBps} y2="12" className="stroke-fb-surface" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        ) : null}
      </svg>
    </div>
  );
}

export interface ColumnBar {
  readonly key: string;
  /** Tooltip text (exact figures); the full data is in the table next to the chart. */
  readonly title: string;
  readonly reconciledBps: number;
  readonly pendingBps: number;
}

const COLUMN_SLOT = 12;
const COLUMN_GAP = 3;
const COLUMN_HEIGHT = 100;
/** Fewer bars than this still use this many slots, so a single date does not become one huge bar. */
const MIN_SLOTS = 8;

/**
 * Stacked columns, one per date: reconciled at the bottom, pending on top.
 * Heights are the Application_Layer's basis-point values (a share of the
 * largest daily total of the currency).
 */
export function ColumnChart({ bars }: { readonly bars: readonly ColumnBar[] }) {
  const slots = Math.max(bars.length, MIN_SLOTS);
  const width = slots * COLUMN_SLOT;
  const barWidth = COLUMN_SLOT - COLUMN_GAP;
  return (
    <svg
      viewBox={`0 0 ${String(width)} ${String(COLUMN_HEIGHT)}`}
      preserveAspectRatio="none"
      className="block h-32 w-full rounded-fb-sm bg-fb-slate-50"
      aria-hidden="true"
      focusable="false"
      data-chart="columns"
    >
      {bars.map((bar, index) => {
        const reconciledHeight = bar.reconciledBps / (FULL_BPS / COLUMN_HEIGHT);
        const pendingHeight = bar.pendingBps / (FULL_BPS / COLUMN_HEIGHT);
        const x = index * COLUMN_SLOT + COLUMN_GAP / 2;
        return (
          <g key={bar.key}>
            <title>{bar.title}</title>
            <rect x={x} y={COLUMN_HEIGHT - reconciledHeight - pendingHeight} width={barWidth} height={pendingHeight} className="fill-fb-amber" />
            <rect x={x} y={COLUMN_HEIGHT - reconciledHeight} width={barWidth} height={reconciledHeight} className="fill-fb-verdant" />
          </g>
        );
      })}
      <line x1="0" y1={COLUMN_HEIGHT} x2={width} y2={COLUMN_HEIGHT} className="stroke-fb-slate-300" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
