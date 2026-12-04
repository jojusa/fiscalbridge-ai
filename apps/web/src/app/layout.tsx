import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
// Self-hosted fonts from @fontsource packages: no request to a font CDN at build or run time.
import "@fontsource-variable/space-grotesk/wght.css";
import "@fontsource-variable/inter/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./globals.css";
import { ClientRuntime } from "../components/client-runtime";
import { LogoMark } from "../components/logo";
import { RealAiBanner } from "../components/real-ai-banner";
import { SimulatedAiBanner } from "../components/simulated-ai-banner";
import { SiteNav } from "../components/site-nav";
import { t } from "../i18n/t";
import { getAppContainer } from "../server/composition";

export const metadata: Metadata = {
  title: { default: t("app.name"), template: `%s · ${t("app.name")}` },
  description: t("app.description"),
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Every page renders per request: Next.js adds the per-request CSP nonce set
  // by `src/proxy.ts` to its scripts only during dynamic rendering.
  await connection();
  const { aiMode } = getAppContainer();
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col">
        <ClientRuntime />
        <a
          href="#main"
          className="sr-only rounded-fb-md bg-fb-surface px-4 py-2 font-medium text-fb-text focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
        >
          {t("a11y.skipToContent")}
        </a>
        <header className="fb-on-ink bg-fb-ink text-fb-on-ink">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
            <Link href="/" aria-label={t("a11y.homeLink")} className="flex shrink-0 items-center gap-3 self-start rounded-fb-md">
              <LogoMark decorative />
              <span className="font-display text-lg font-semibold tracking-tight">{t("app.name")}</span>
            </Link>
            <SiteNav />
          </div>
        </header>
        {aiMode === "simulated" ? <SimulatedAiBanner /> : null}
        {aiMode === "real" ? <RealAiBanner /> : null}
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
          {children}
        </main>
        <footer className="border-t border-fb-border bg-fb-surface">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 py-4 text-sm text-fb-muted">
            <p className="font-medium text-fb-text" data-testid="synthetic-notice">
              {t("notice.synthetic")}
            </p>
            <p>{t("footer.license")}</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
