# FiscalBridge AI design tokens: "Ledger Dusk"

The visual identity of the FiscalBridge AI web app (Requirement 11.10). Values live in two places that a unit test keeps identical:

- `src/design/tokens.ts`: the reviewable list, used by tests and TypeScript code.
- `src/app/globals.css`: the same values in a Tailwind CSS v4 `@theme` block, which generates the utility classes.

`src/design/tokens.test.ts` fails when the two disagree or when a documented text pairing drops below its WCAG contrast minimum.

## Color

### Brand hues

| Token | Hex | Use |
|---|---|---|
| `fb-ink` | `#1E2A4A` | Deep indigo. Header background, primary text, logo tile |
| `fb-bridge` | `#0FB5A6` | Teal accent. Logo arc, primary action background (with ink text) |
| `fb-amber` | `#E8A317` | Warning accent (borders, decorative only) |
| `fb-crimson` | `#D14343` | Danger accent (borders, decorative only) |
| `fb-verdant` | `#2E9E6B` | Success accent (borders, decorative only) |

The bright brand hues are never used for small text on light backgrounds. Text uses the semantic roles below.

### Neutral slate scale

| Token | Hex |
|---|---|
| `fb-slate-50` | `#F6F7FB` |
| `fb-slate-100` | `#ECEEF3` |
| `fb-slate-200` | `#D5D9E5` |
| `fb-slate-300` | `#C3C8D6` |
| `fb-slate-500` | `#8C93A8` |
| `fb-slate-700` | `#4A5573` |
| `fb-slate-900` | `#1E2A4A` |

### Semantic roles

| Token | Hex | Use |
|---|---|---|
| `fb-bg` | `#F6F7FB` | Page background |
| `fb-surface` | `#FFFFFF` | Cards, tables, footer |
| `fb-text` | `#1E2A4A` | Body text |
| `fb-muted` | `#4A5573` | Secondary text |
| `fb-border` | `#D5D9E5` | Decorative dividers and card borders |
| `fb-border-strong` | `#8C93A8` | Borders of form controls (3:1 non-text contrast) |
| `fb-accent` | `#0FB5A6` | Primary action background |
| `fb-accent-strong` | `#0B6B63` | Accent text and links on light backgrounds |
| `fb-success` | `#1D6B48` | Success text |
| `fb-warning` | `#8A5A00` | Warning text |
| `fb-danger` | `#B42F2F` | Error text |
| `fb-info` | `#1F5AA6` | Informational text |
| `fb-on-ink` | `#FFFFFF` | Text on the ink header |
| `fb-on-ink-muted` | `#C3C8D6` | Secondary text on the ink header |
| `fb-focus` | `#0B6B63` | Focus ring on light backgrounds |
| `fb-focus-on-ink` | `#5EE0D3` | Focus ring inside `.fb-on-ink` regions |

Tailwind classes follow the token name: `bg-fb-surface`, `text-fb-muted`, `border-fb-border-strong`.

### Badge tones

Each status and anomaly badge uses one tone: tinted background, strong foreground (text and icon) and border. Classes: `bg-tone-<tone>-bg text-tone-<tone>-fg border-tone-<tone>-border`.

| Tone | Background | Foreground | Border |
|---|---|---|---|
| `verdant` | `#E3F4EC` | `#1D6B48` | `#9ED3B9` |
| `teal` | `#DDF4F1` | `#0B6B63` | `#8ED8CF` |
| `amber` | `#FDF1D8` | `#8A5A00` | `#F0C66B` |
| `crimson` | `#FBE4E4` | `#A12D2D` | `#EFA3A3` |
| `slate` | `#ECEEF3` | `#4A5573` | `#C3C8D6` |
| `violet` | `#EEE8FB` | `#5B3BA8` | `#C6B5EE` |
| `orange` | `#FDE9DC` | `#9A4310` | `#F2B48D` |
| `blue` | `#E2EDFB` | `#1F5AA6` | `#A6C5EE` |
| `indigo` | `#E4E7F2` | `#1E2A4A` | `#B4BBD3` |

## Status and anomaly badges

`src/components/status-badge.tsx` renders every Match_Status, Movement_Status and Anomaly_Type with a color, an icon and a text label (Requirement 11.7). Within each set, every value has a different tone, a different icon and a different label (checked by `src/components/status-visuals.test.ts`). The label is visible text and the icon is `aria-hidden`, so the status never depends on color alone. Badges render the status they receive and derive nothing (Requirement 1.5).

| Set | Value | Tone | Icon | Label |
|---|---|---|---|---|
| Match_Status | Auto_Reconciled | verdant | check-double | Auto-reconciled |
| Match_Status | Pending_Review | amber | clock | Pending review |
| Match_Status | Manually_Reconciled | teal | user-check | Manually reconciled |
| Match_Status | Rejected | crimson | x-circle | Rejected |
| Match_Status | Superseded | slate | layers | Superseded |
| Match_Status | Reversed | violet | undo | Reversed |
| Movement_Status | Auto_Reconciled | verdant | check-double | Auto-reconciled |
| Movement_Status | Manually_Reconciled | teal | user-check | Manually reconciled |
| Movement_Status | Pending_Review | amber | clock | Pending review |
| Movement_Status | Unmatched | indigo | circle-dashed | Unmatched |
| Anomaly_Type | Amount_Difference | amber | delta | Amount difference |
| Anomaly_Type | Ambiguous_Match | violet | question | Ambiguous match |
| Anomaly_Type | Potential_Duplicate | orange | copy | Potential duplicate |
| Anomaly_Type | Reference_Collision | crimson | hash | Reference collision |
| Anomaly_Type | Currency_Mismatch | blue | exchange | Currency mismatch |
| Anomaly_Type | Possible_Bank_Fee | teal | receipt | Possible bank fee |
| Anomaly_Type | Unmatched_Bank_Movement | slate | bank | Unmatched bank movement |
| Anomaly_Type | Unmatched_Ledger_Movement | indigo | book | Unmatched ledger movement |

The same status uses the same tone and icon in the Match_Status and Movement_Status sets. Icons are original inline SVG (`src/components/icons.tsx`), drawn on a 24 × 24 grid with `currentColor` strokes.

## Contrast

Ratios computed with the WCAG 2.2 relative-luminance formula (sRGB). Normal text needs 4.5:1 (SC 1.4.3, level AA). Focus rings and control borders need 3:1 against the adjacent color (SC 1.4.11). The test suite recomputes every ratio below.

| Pairing | Ratio | Minimum |
|---|---|---|
| `fb-text` on `fb-bg` | 13.21 | 4.5 |
| `fb-text` on `fb-surface` | 14.14 | 4.5 |
| `fb-muted` on `fb-bg` | 6.91 | 4.5 |
| `fb-muted` on `fb-surface` | 7.40 | 4.5 |
| `fb-on-ink` on `fb-ink` | 14.14 | 4.5 |
| `fb-on-ink-muted` on `fb-ink` | 8.45 | 4.5 |
| `fb-bridge` on `fb-ink` | 5.51 | 4.5 |
| `fb-ink` on `fb-accent` (primary button) | 5.51 | 4.5 |
| `fb-accent-strong` on `fb-surface` | 6.37 | 4.5 |
| `fb-success` on `fb-surface` | 6.46 | 4.5 |
| `fb-warning` on `fb-surface` | 5.93 | 4.5 |
| `fb-danger` on `fb-surface` | 6.20 | 4.5 |
| `fb-info` on `fb-surface` | 6.84 | 4.5 |
| `fb-focus` ring on `fb-bg` | 5.95 | 3 |
| `fb-focus` ring on `fb-surface` | 6.37 | 3 |
| `fb-focus-on-ink` ring on `fb-ink` | 8.81 | 3 |
| `fb-border-strong` on `fb-surface` | 3.06 | 3 |
| tone `verdant` text on tone background | 5.67 | 4.5 |
| tone `teal` text on tone background | 5.55 | 4.5 |
| tone `amber` text on tone background | 5.29 | 4.5 |
| tone `crimson` text on tone background | 5.91 | 4.5 |
| tone `slate` text on tone background | 6.37 | 4.5 |
| tone `violet` text on tone background | 6.67 | 4.5 |
| tone `orange` text on tone background | 5.61 | 4.5 |
| tone `blue` text on tone background | 5.78 | 4.5 |
| tone `indigo` text on tone background | 11.45 | 4.5 |

Tone borders (for example `#9ED3B9`) are decorative: the badge is identified by its text label, so they carry no contrast requirement.

## Focus

Every focusable element gets a visible `:focus-visible` outline: 3 px solid `fb-focus`, offset 2 px (`src/app/globals.css`). Inside the ink header (`.fb-on-ink`) the outline switches to `fb-focus-on-ink`. A "Skip to main content" link is the first focusable element of every page. Animations and transitions are reduced to near zero under `prefers-reduced-motion: reduce`.

## Typography

| Role | Token | Family | Source package |
|---|---|---|---|
| Display (headings, product name) | `font-display` | Space Grotesk (variable) | `@fontsource-variable/space-grotesk` |
| Body (default `font-sans`) | `font-body` | Inter (variable) | `@fontsource-variable/inter` |
| Numbers and amounts | `font-mono` | IBM Plex Mono 400 and 500, Latin subset | `@fontsource/ibm-plex-mono` |

Each stack ends with system fallbacks (`"Segoe UI", system-ui, sans-serif` or `ui-monospace, "Cascadia Mono", Consolas, monospace`).

The fonts are self-hosted. `src/app/layout.tsx` imports the `@fontsource` CSS files, and Next.js bundles the `.woff2` files into `.next/static`. Nothing is fetched from a font CDN at build or run time, so builds and tests open no connection to a non-local host, and a later Content-Security-Policy can keep `font-src 'self'`. `next/font/google` is not used because it downloads fonts from Google during the build.

The font files are licensed under the SIL Open Font License 1.1 (`OFL-1.1`). The license allowlist (task 14.2) must accept `OFL-1.1` for these three packages.

Amounts use the `fb-amount` utility: `font-mono` with `font-variant-numeric: tabular-nums`, so columns of numbers align.

Type scale: the Tailwind CSS defaults, `text-xs` (12 px) through `text-4xl` (36 px). Page titles use `text-3xl` (30 px) on small screens and `text-4xl` (36 px) from the `sm` breakpoint. Section titles use `text-xl` (20 px), body copy `text-base` (16 px) or `text-lg` (18 px), and badges `text-xs` (12 px, weight 500).

## Spacing and radius

- Spacing: `--spacing: 0.25rem`, so each Tailwind spacing step is 4 px at the default 16 px root size (`p-1` = 4 px, `p-4` = 16 px, `gap-3` = 12 px).
- Radius: `rounded-fb-sm` 4 px, `rounded-fb-md` 8 px, `rounded-fb-lg` 12 px. Badges use `rounded-full`.
- Layout width: content is centered in `max-w-6xl` (1152 px) with 16 px side padding, so the 375 px viewport has no horizontal scroll (Requirement 11.12).

## Logo

The logo (`src/components/logo.tsx`, favicon `src/app/icon.svg`) is original artwork: an ink rounded tile with a teal bridge arc over two white ledger columns on a common base line. It uses only `fb-ink`, `fb-bridge` and white, and contains no third-party marks. Next to the visible product name the logo is decorative (`aria-hidden`). On its own it has the accessible name "FiscalBridge AI logo".

## Amount display

`src/format/amount.ts` formats amounts for display without floating point (Requirements 4.9, 11.9). It takes the decimal string produced by `formatMinorUnits` or `formatMoney` from bigint minor units and inserts the locale's grouping, decimal and minus symbols. `Intl.NumberFormat` is used only to read those symbols from a fixed string sample, never to format an amount. `npm run dep:check` fails if the module calls `parseFloat`, `Number.parseFloat` or `toFixed`. Digits stay ASCII and integer digits are grouped in threes. That is correct for the only P0 locale, `en`, and a locale with a different digit system or grouping size would need its own rule.

## Messages

All user-visible strings come from `src/i18n/en.json` through `t(key, params?)` in `src/i18n/t.ts` (Requirement 11.9). Message keys are type-checked. Interpolation inserts parameters as plain text in a single pass, so a parameter can never inject markup or expand another placeholder. `codeMessage(code)` maps a stable error, warning or fallback code to its message, with a generic message for unknown codes.

## Charts, tables and identifiers (FB-UX-01)

Owner-approved executive dashboard: white cards with soft borders and a faint shadow (`ui.card`), exact figures in two columns and two compact charts per currency. No new color token was added.

### Chart palette

| Meaning | Token | Notes |
|---|---|---|
| Reconciled | `fb-verdant` (emerald) | Fill and stroke; text uses `fb-success` |
| Pending | `fb-amber` | Fill and stroke; text uses `fb-warning` |
| Empty track | `fb-slate-100` | |
| Critical anomaly, error | `fb-crimson` / `fb-danger` | Red is used for nothing else: the `critical` review priority, the reference collision, rejected matches and errors |

Charts are SVG without a chart library. The SVG is decorative (`aria-hidden`); a legend or table next to every chart gives each figure as text, so no information depends on color or on the drawing. Non-text contrast of the fills on white is 3.38:1 (emerald) and 2.17:1 (amber), and emerald against amber is 1.56:1, so the charts are redundant with the text by design (WCAG 2.2 SC 1.4.11 exception for information available as text). The stacked bar also has a white divider between its segments.

### Chart values are approximations, and they are labelled

| Chart | Source of the lengths | Rounding |
|---|---|---|
| Donut (by number of movements) | Counts of bank movements by `bankByStatus` (`countSplit`) | Basis points, rounded down |
| Stacked bar (by amount) | Bigint division of the reconciled and pending bank amounts of one currency (`amountSplit`) | Basis points (0.01%), rounded down; the pending share is the complement |
| Timeline columns | `reconciledBarBps` and `pendingBarBps` computed by the Application_Layer | Basis points of the largest daily total |

The chart indicators come from the Application_Layer (`packages/reconciliation-application/src/use-cases/dashboard-indicators.ts`: `currencyIndicators`, `countSplit`, `amountSplit`). They return no value for two currencies or two scales (`CURRENCY_MISMATCH`), never holds an amount in a JavaScript number, and is tested above 2^53 minor units. The dashboard prints the note "Chart note: bar lengths are rounded to 0.01% for display only. The amounts listed are exact." Chart lengths feed no other calculation and no export.

### Identifiers

Long IDs are shown in a short form by `abbreviateId` (`src/format/identifier.ts`): the readable type prefix (`BANK-`, `LEDGER-`, `MCH-`, `ANM-`) plus the first and last four characters of the hash, for example `BANK-3fa9…7f2a`. A movement row shows its External_ID when the file has one. `IdChip` keeps the full ID in the `title` attribute, in a visually hidden copy for assistive technology (when the visible text is a shortened hash) and on the clipboard through a copy button with a live-region confirmation. The match detail screen shows IDs whole (`IdChip full`). Links, API calls and exports always use the full ID.

### Tables

- Compact rows (`ui.thCompact`, `ui.tdCompact`), one line per cell; reference and description are cut with an ellipsis and keep the full text in `title`.
- A scrollable table sits in `TableScroll`: focusable, `role="region"`, named, and `relative` so visually hidden text cannot widen the page.
- The filter form keeps the search field visible and moves the other filters into a panel that starts open when one of them is in use. Closed fields are still submitted.
- Pagination shows first, previous, next and last links and the "Showing x to y of z" range.
- A round icon next to a movement status marks an anomaly (`StatusBadge compact`). The label is visually hidden text and a tooltip, and a legend above the table lists all types.

### Anomaly center

`src/components/anomalies/anomaly-classification.ts` is a fixed table by Anomaly_Type: a category (match uncertainty, value differences, unmatched movements) and a review priority (critical, high, medium, low). It is a reading aid. The engine does not score anomalies, nothing is stored or exported, and no match depends on it. Engine evidence (blue, solid border, shield icon) and AI explanations (violet, dashed border, flask icon) are styled differently, and the explanation panel keeps verified facts and hypotheses in separate sections.

### Manual review

The selected match shows the bank and ledger movement side by side. A row that differs is marked with the text "Differs" and an amber tint. Whether the amounts differ comes from the engine's `amountDifference` (absent for two currencies, shown as "Not comparable"), and the date gap from `dateDifferenceDays`. Descriptions are shown for context and are not part of the check.

### Tests

Unit: `dashboard-indicators.test.ts` (reconciliation-application), `dashboard-panels.test.ts`, `identifier.test.ts`, `anomaly-classification.test.ts`. E2E (task 12.13): `e2e/layout-keyboard.spec.ts` (no horizontal scroll at 375 px and 1440 px, skip link, Tab reachability, visible focus outline, short IDs and copy button, filters and pagination) and `e2e/accessibility.spec.ts` (axe-core on every screen and interactive state, zero serious or critical violations; needs the `axe-core` devDependency of `apps/web`).