// Inline SVG icons (24 × 24 grid, stroked with currentColor). Original artwork,
// no third-party icon set. Icons are decorative: the adjacent text label carries
// the meaning, so every icon is hidden from assistive technology.

interface IconShape {
  readonly d: string;
  readonly dashed?: boolean;
}

const ICONS = {
  "check-double": [{ d: "M2 13l4 4L16 7" }, { d: "M12 17L22 7" }],
  check: [{ d: "M5 12l5 5L20 7" }],
  alert: [{ d: "M12 3L2 21h20L12 3z" }, { d: "M12 10v5M12 18h.01" }],
  shield: [{ d: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" }, { d: "M9 12l2 2 4-4" }],
  "arrow-down": [{ d: "M12 4v16M6 14l6 6 6-6" }],
  "arrow-up": [{ d: "M12 20V4M6 10l6-6 6 6" }],
  "user-check": [
    { d: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" },
    { d: "M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 4 1.5" },
    { d: "M16 17l2 2 4-4" },
  ],
  clock: [{ d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" }, { d: "M12 7v5l3 3" }],
  "x-circle": [{ d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" }, { d: "M15 9l-6 6M9 9l6 6" }],
  layers: [{ d: "M12 3l9 5-9 5-9-5 9-5z" }, { d: "M3 13l9 5 9-5" }],
  undo: [{ d: "M9 14L4 9l5-5" }, { d: "M4 9h10a6 6 0 0 1 0 12h-3" }],
  "circle-dashed": [{ d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", dashed: true }],
  delta: [{ d: "M12 4L3 20h18L12 4z" }],
  question: [
    { d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" },
    { d: "M9.1 9a3 3 0 1 1 4.4 2.6c-.9.5-1.5 1.2-1.5 2.4" },
    { d: "M12 17h.01" },
  ],
  copy: [{ d: "M8 8h12v12H8z" }, { d: "M4 16V4h12" }],
  hash: [{ d: "M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" }],
  exchange: [{ d: "M7 4L3 8l4 4" }, { d: "M3 8h14" }, { d: "M17 12l4 4-4 4" }, { d: "M21 16H7" }],
  receipt: [{ d: "M6 2h12v20l-3-2-3 2-3-2-3 2V2z" }, { d: "M9 7h6M9 11h6M9 15h4" }],
  bank: [{ d: "M3 10l9-6 9 6" }, { d: "M5 10v8M9.5 10v8M14.5 10v8M19 10v8" }, { d: "M3 21h18" }],
  book: [{ d: "M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3V4z" }, { d: "M4 17a3 3 0 0 1 3-3h11" }],
  sparkle: [{ d: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6z" }],
  flask: [{ d: "M9 3h6" }, { d: "M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3" }, { d: "M7.5 15h9" }],
  "list-check": [{ d: "M4 6h10M4 12h10M4 18h6" }, { d: "M15 17l2 2 4-4" }],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps {
  readonly name: IconName;
  readonly className?: string;
}

export function Icon({ name, className }: IconProps) {
  const shapes: readonly IconShape[] = ICONS[name];
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {shapes.map((shape) => (
        <path key={shape.d} d={shape.d} strokeDasharray={shape.dashed === true ? "3 3" : undefined} />
      ))}
    </svg>
  );
}
