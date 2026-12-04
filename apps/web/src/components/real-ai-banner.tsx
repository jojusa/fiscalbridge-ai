// "Real AI" banner (FB-AI-REAL-01). The root layout renders it on every screen while the effective
// AI_Mode is `real`, so every page that can show an Explanation says that a real external model may
// write it and that data the visitor imports is never sent. The Simulated AI banner is the
// counterpart for the mock provider. Presentation only; the mode is read in the layout from the
// composition root.

import { t } from "../i18n/t";

export function RealAiBanner() {
  return (
    <div role="note" data-testid="real-ai-banner" className="border-b border-tone-blue-border bg-tone-blue-bg text-tone-blue-fg">
      <p className="mx-auto w-full max-w-6xl px-4 py-2 text-sm font-medium">{t("banner.realAi")}</p>
    </div>
  );
}
