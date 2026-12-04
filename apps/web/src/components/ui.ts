// Shared Tailwind class sets of the screens ("Ledger Dusk" tokens, DESIGN_TOKENS.md).
// Focus styles come from the global `:focus-visible` rule (Requirement 11.11).

export const ui = Object.freeze({
  /** White card with a soft border and a faint shadow. */
  card: "rounded-fb-lg border border-fb-border bg-fb-surface p-4 shadow-sm sm:p-6",
  sectionTitle: "font-display text-xl font-semibold text-fb-ink",
  pageTitle: "font-display text-2xl font-semibold tracking-tight text-fb-ink sm:text-3xl",
  lead: "max-w-3xl text-fb-muted",
  label: "text-sm font-medium text-fb-text",
  hint: "text-xs text-fb-muted",
  input:
    "w-full min-w-0 rounded-fb-md border border-fb-border-strong bg-fb-surface px-3 py-2 text-fb-text aria-invalid:border-fb-danger disabled:cursor-not-allowed disabled:bg-fb-slate-100",
  checkbox: "size-4 shrink-0 accent-fb-accent-strong",
  buttonPrimary:
    "inline-flex items-center justify-center gap-2 rounded-fb-md bg-fb-accent-strong px-4 py-2 font-semibold text-fb-on-ink hover:bg-fb-ink disabled:cursor-not-allowed disabled:opacity-60",
  buttonAccent:
    "inline-flex items-center justify-center gap-2 rounded-fb-md bg-fb-accent px-5 py-3 font-semibold text-fb-ink hover:bg-fb-bridge/80 disabled:cursor-not-allowed disabled:opacity-60",
  buttonSecondary:
    "inline-flex items-center justify-center gap-2 rounded-fb-md border border-fb-border-strong bg-fb-surface px-4 py-2 font-medium text-fb-text hover:bg-fb-slate-100 disabled:cursor-not-allowed disabled:opacity-60",
  link: "font-medium text-fb-accent-strong underline underline-offset-2 hover:text-fb-ink",
  issue: "text-sm text-fb-danger",
  /** `relative` keeps visually hidden (absolutely positioned) text inside the scroll area, so it cannot widen the page. */
  tableWrap: "relative max-w-full overflow-x-auto rounded-fb-md border border-fb-border bg-fb-surface",
  table: "min-w-full border-collapse text-left text-sm",
  th: "border-b border-fb-border bg-fb-slate-50 px-3 py-2 text-xs font-semibold text-fb-muted",
  td: "border-b border-fb-border px-3 py-2 align-top",
  /** Dense table cells: one line per row where the content allows it. */
  thCompact: "border-b border-fb-border bg-fb-slate-50 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-fb-muted",
  tdCompact: "border-b border-fb-border px-2.5 py-1.5 align-middle",
  /** A row that is hovered or focused inside gets a faint highlight. */
  rowHover: "hover:bg-fb-slate-50 focus-within:bg-fb-slate-50",
});
