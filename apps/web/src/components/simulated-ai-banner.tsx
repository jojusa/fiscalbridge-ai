// "Simulated AI" banner (Requirement 11.14). The root layout renders it on
// every screen while the effective AI_Mode is `simulated`, so every page that
// can show an Explanation carries the notice that explanations come from a
// mock provider, not a real model. Presentation only; the mode is read in the
// layout from the composition root.

import { t } from "../i18n/t";

export function SimulatedAiBanner() {
  return (
    <div role="note" data-testid="simulated-ai-banner" className="border-b border-tone-violet-border bg-tone-violet-bg text-tone-violet-fg">
      <p className="mx-auto w-full max-w-6xl px-4 py-2 text-sm font-medium">{t("banner.simulatedAi")}</p>
    </div>
  );
}
