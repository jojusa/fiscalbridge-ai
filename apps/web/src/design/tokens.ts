// FiscalBridge AI design tokens, "Ledger Dusk" (Requirement 11.10).
//
// This module is the reviewable list of token values. `src/app/globals.css`
// exposes the same values to Tailwind CSS through `@theme`; a unit test keeps the
// two in sync and checks the WCAG contrast of every documented text pairing.
// See apps/web/DESIGN_TOKENS.md.

/** Brand and semantic colors. Keys map to `--color-fb-<key>` CSS variables. */
export const COLORS = {
  // Brand hues
  ink: "#1E2A4A",
  bridge: "#0FB5A6",
  amber: "#E8A317",
  crimson: "#D14343",
  verdant: "#2E9E6B",
  // Neutral slate scale
  "slate-50": "#F6F7FB",
  "slate-100": "#ECEEF3",
  "slate-200": "#D5D9E5",
  "slate-300": "#C3C8D6",
  "slate-500": "#8C93A8",
  "slate-700": "#4A5573",
  "slate-900": "#1E2A4A",
  // Semantic roles
  bg: "#F6F7FB",
  surface: "#FFFFFF",
  text: "#1E2A4A",
  muted: "#4A5573",
  border: "#D5D9E5",
  "border-strong": "#8C93A8",
  accent: "#0FB5A6",
  "accent-strong": "#0B6B63",
  success: "#1D6B48",
  warning: "#8A5A00",
  danger: "#B42F2F",
  info: "#1F5AA6",
  "on-ink": "#FFFFFF",
  "on-ink-muted": "#C3C8D6",
  focus: "#0B6B63",
  "focus-on-ink": "#5EE0D3",
} as const;

export type ColorToken = keyof typeof COLORS;

/** Badge tones: tinted background, strong foreground and border. Keys map to `--color-tone-<tone>-<part>`. */
export const TONES = {
  verdant: { bg: "#E3F4EC", fg: "#1D6B48", border: "#9ED3B9" },
  teal: { bg: "#DDF4F1", fg: "#0B6B63", border: "#8ED8CF" },
  amber: { bg: "#FDF1D8", fg: "#8A5A00", border: "#F0C66B" },
  crimson: { bg: "#FBE4E4", fg: "#A12D2D", border: "#EFA3A3" },
  slate: { bg: "#ECEEF3", fg: "#4A5573", border: "#C3C8D6" },
  violet: { bg: "#EEE8FB", fg: "#5B3BA8", border: "#C6B5EE" },
  orange: { bg: "#FDE9DC", fg: "#9A4310", border: "#F2B48D" },
  blue: { bg: "#E2EDFB", fg: "#1F5AA6", border: "#A6C5EE" },
  indigo: { bg: "#E4E7F2", fg: "#1E2A4A", border: "#B4BBD3" },
} as const;

export type Tone = keyof typeof TONES;

/** Font stacks. Families are self-hosted from @fontsource packages; no font is fetched at build or run time. */
export const FONTS = {
  display: '"Space Grotesk Variable", "Segoe UI", system-ui, sans-serif',
  body: '"Inter Variable", "Segoe UI", system-ui, sans-serif',
  mono: '"IBM Plex Mono", ui-monospace, "Cascadia Mono", Consolas, monospace',
} as const;

/** Tailwind spacing base: every spacing utility is a multiple of 4 px (0.25rem at a 16 px root). */
export const SPACING_BASE = "0.25rem";

/** Text pairings used by the UI, with the minimum WCAG 2.2 contrast each must meet. */
export interface ContrastPairing {
  readonly name: string;
  readonly foreground: string;
  readonly background: string;
  /** 4.5 for normal text (AA), 3 for non-text indicators such as focus rings (SC 1.4.11). */
  readonly minimum: 4.5 | 3;
}

export const CONTRAST_PAIRINGS: readonly ContrastPairing[] = [
  { name: "text on bg", foreground: COLORS.text, background: COLORS.bg, minimum: 4.5 },
  { name: "text on surface", foreground: COLORS.text, background: COLORS.surface, minimum: 4.5 },
  { name: "muted on bg", foreground: COLORS.muted, background: COLORS.bg, minimum: 4.5 },
  { name: "muted on surface", foreground: COLORS.muted, background: COLORS.surface, minimum: 4.5 },
  { name: "on-ink on ink", foreground: COLORS["on-ink"], background: COLORS.ink, minimum: 4.5 },
  { name: "on-ink-muted on ink", foreground: COLORS["on-ink-muted"], background: COLORS.ink, minimum: 4.5 },
  { name: "bridge on ink", foreground: COLORS.bridge, background: COLORS.ink, minimum: 4.5 },
  { name: "ink on accent", foreground: COLORS.ink, background: COLORS.accent, minimum: 4.5 },
  { name: "accent-strong on surface", foreground: COLORS["accent-strong"], background: COLORS.surface, minimum: 4.5 },
  { name: "success on surface", foreground: COLORS.success, background: COLORS.surface, minimum: 4.5 },
  { name: "warning on surface", foreground: COLORS.warning, background: COLORS.surface, minimum: 4.5 },
  { name: "danger on surface", foreground: COLORS.danger, background: COLORS.surface, minimum: 4.5 },
  { name: "info on surface", foreground: COLORS.info, background: COLORS.surface, minimum: 4.5 },
  { name: "focus ring on bg", foreground: COLORS.focus, background: COLORS.bg, minimum: 3 },
  { name: "focus ring on surface", foreground: COLORS.focus, background: COLORS.surface, minimum: 3 },
  { name: "focus ring on ink", foreground: COLORS["focus-on-ink"], background: COLORS.ink, minimum: 3 },
  { name: "border-strong on surface", foreground: COLORS["border-strong"], background: COLORS.surface, minimum: 3 },
  ...Object.entries(TONES).map(
    ([tone, value]): ContrastPairing => ({
      name: `tone ${tone} text on tone background`,
      foreground: value.fg,
      background: value.bg,
      minimum: 4.5,
    }),
  ),
];
