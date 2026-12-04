// Landing screen (Requirements 11.1, 11.13, 12.5): product summary, the
// synthetic-data notice, "Try instant demo", the step-by-step import flow and
// the status legend. When the Demo_Session already has a run, a link leads
// back to its dashboard.
//
// FB-UX-01: a hero that states the value proposition (the deterministic engine
// decides, AI only explains, a person approves), the four matching rules in
// order with their default outcome, and the existing steps and legend. The
// artwork is abstract and decorative: it shows no figures, so nothing on this
// screen can be mistaken for engine output.

import { ANOMALY_TYPES, MATCH_STATUSES, MOVEMENT_STATUSES, type MatchStatus } from "@fiscalbridge/financial-contracts";
import Link from "next/link";
import { Icon, type IconName } from "../components/icons";
import { LogoMark } from "../components/logo";
import { StatusBadge } from "../components/status-badge";
import { TryDemoButton } from "../components/try-demo-button";
import { ui } from "../components/ui";
import { t, type MessageKey } from "../i18n/t";
import { getCurrentRun } from "../server/pages/current-run";

interface Step {
  readonly href: string;
  readonly icon: IconName;
  readonly titleKey: MessageKey;
  readonly bodyKey: MessageKey;
}

const STEPS: readonly Step[] = [
  { href: "/import/bank", icon: "bank", titleKey: "landing.step.bank.title", bodyKey: "landing.step.bank.body" },
  { href: "/import/ledger", icon: "book", titleKey: "landing.step.ledger.title", bodyKey: "landing.step.ledger.body" },
  { href: "/configure", icon: "layers", titleKey: "landing.step.configure.title", bodyKey: "landing.step.configure.body" },
];

interface Pillar {
  readonly icon: IconName;
  readonly titleKey: MessageKey;
  readonly bodyKey: MessageKey;
}

const PILLARS: readonly Pillar[] = [
  { icon: "shield", titleKey: "landing.pillar.engine.title", bodyKey: "landing.pillar.engine.body" },
  { icon: "flask", titleKey: "landing.pillar.ai.title", bodyKey: "landing.pillar.ai.body" },
  { icon: "user-check", titleKey: "landing.pillar.human.title", bodyKey: "landing.pillar.human.body" },
];

interface RuleStep {
  readonly id: "R1_EXACT" | "R2_REFERENCE" | "R3_AMOUNT_DATE" | "R4_AMOUNT_DIFFERENCE";
  readonly bodyKey: MessageKey;
  /** Default outcome of the rule (Requirement 6): R3 and R4 propose a match for review. */
  readonly outcome: MatchStatus;
}

const RULES: readonly RuleStep[] = [
  { id: "R1_EXACT", bodyKey: "landing.rule.R1_EXACT", outcome: "Auto_Reconciled" },
  { id: "R2_REFERENCE", bodyKey: "landing.rule.R2_REFERENCE", outcome: "Auto_Reconciled" },
  { id: "R3_AMOUNT_DATE", bodyKey: "landing.rule.R3_AMOUNT_DATE", outcome: "Pending_Review" },
  { id: "R4_AMOUNT_DIFFERENCE", bodyKey: "landing.rule.R4_AMOUNT_DIFFERENCE", outcome: "Pending_Review" },
];

/** Abstract bank-to-ledger bridge: two stacks of bars joined by arcs. Decorative, no data. */
function BridgeArtwork() {
  const rows = [28, 64, 100, 136];
  const connector = (index: number, y: number): string => {
    const start = index % 2 === 0 ? 90 : 74;
    const end = index % 2 === 0 ? 230 : 246;
    return `M ${String(start)} ${String(y + 9)} C 130 ${String(y + 9)}, 190 ${String(y + 9)}, ${String(end)} ${String(y + 9)}`;
  };
  return (
    <svg viewBox="0 0 320 190" className="h-auto w-full" aria-hidden="true" focusable="false">
      <text x="20" y="16" className="fill-fb-on-ink-muted" fontSize="10" letterSpacing="1.5">
        {t("landing.art.bank")}
      </text>
      <text x="300" y="16" textAnchor="end" className="fill-fb-on-ink-muted" fontSize="10" letterSpacing="1.5">
        {t("landing.art.ledger")}
      </text>
      {rows.map((y, index) => (
        <g key={y}>
          <rect x="20" y={y} width={index % 2 === 0 ? 70 : 54} height="18" rx="5" className="fill-white/15" />
          <rect x={index % 2 === 0 ? 230 : 246} y={y} width={index % 2 === 0 ? 70 : 54} height="18" rx="5" className="fill-white/15" />
          <path
            d={connector(index, y)}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={index === 3 ? "4 5" : undefined}
            className={index === 3 ? "stroke-fb-amber" : "stroke-fb-bridge"}
          />
        </g>
      ))}
      <path d="M 120 172 Q 160 150 200 172" fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-fb-bridge" />
    </svg>
  );
}

interface LandingPageProps {
  readonly searchParams: Promise<Readonly<Record<string, string | readonly string[] | undefined>>>;
}

export default async function LandingPage({ searchParams }: LandingPageProps) {
  const { latestRunId } = await getCurrentRun();
  const deleted = (await searchParams).deleted === "1";
  return (
    <div className="flex flex-col gap-12">
      {deleted ? (
        <p role="status" data-testid="deleted-notice" className="rounded-fb-md border border-tone-verdant-border bg-tone-verdant-bg px-4 py-3 font-medium text-tone-verdant-fg">
          {t("landing.deleted")}
        </p>
      ) : null}

      <section aria-labelledby="landing-title" className="fb-on-ink relative overflow-hidden rounded-fb-lg bg-fb-ink text-fb-on-ink shadow-sm">
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-24 size-80 rounded-full bg-fb-bridge/20 blur-3xl" />
        <div className="relative grid grid-cols-1 gap-8 p-6 sm:p-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-center">
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-3">
              <LogoMark decorative />
              <p className="font-display text-lg font-semibold">{t("app.name")}</p>
            </div>
            <p className="text-sm font-semibold tracking-wide text-fb-focus-on-ink">{t("landing.kicker")}</p>
            <h1 id="landing-title" className="max-w-3xl font-display text-3xl font-semibold tracking-tight sm:text-4xl lg:text-5xl">
              {t("landing.title")}
            </h1>
            <p className="max-w-2xl text-lg text-fb-on-ink-muted">{t("landing.lead")}</p>
            <p className="max-w-2xl text-fb-on-ink-muted">{t("landing.principle")}</p>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-start gap-3">
                <TryDemoButton prominent onDark />
                <Link href="/import/bank" className="inline-flex items-center justify-center gap-2 rounded-fb-md border border-fb-on-ink-muted px-5 py-3 font-semibold text-fb-on-ink hover:bg-white/10">
                  {t("landing.importOwn")}
                </Link>
              </div>
              <p className="text-sm text-fb-on-ink-muted">{t("landing.tryDemoHint")}</p>
              {latestRunId === null ? null : (
                <p>
                  <Link href="/dashboard" className="font-medium text-fb-focus-on-ink underline underline-offset-2 hover:text-fb-on-ink">
                    {t("landing.continueRun")}
                  </Link>
                </p>
              )}
            </div>
            <p
              data-testid="landing-notice"
              className="max-w-2xl rounded-fb-md border-l-4 border-fb-amber bg-tone-amber-bg px-4 py-3 font-medium text-tone-amber-fg"
            >
              {t("notice.synthetic")}
            </p>
          </div>
          <div className="rounded-fb-lg border border-white/10 bg-white/5 p-4 sm:p-6">
            <BridgeArtwork />
            <p className="mt-2 text-center text-xs text-fb-on-ink-muted">{t("landing.art.caption")}</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="pillars-title" className="flex flex-col gap-4">
        <h2 id="pillars-title" className={ui.sectionTitle}>
          {t("landing.pillars.title")}
        </h2>
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PILLARS.map((pillar) => (
            <li key={pillar.titleKey} className={`${ui.card} flex flex-col gap-3`}>
              <span className="inline-flex size-10 items-center justify-center rounded-full bg-tone-teal-bg text-tone-teal-fg">
                <Icon name={pillar.icon} />
              </span>
              <h3 className="font-display text-lg font-semibold text-fb-ink">{t(pillar.titleKey)}</h3>
              <p className="text-sm text-fb-muted">{t(pillar.bodyKey)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="rules-title" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="rules-title" className={ui.sectionTitle}>
            {t("landing.rules.title")}
          </h2>
          <p className={ui.lead}>{t("landing.rules.lead")}</p>
        </div>
        <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {RULES.map((rule, index) => (
            <li key={rule.id} className={`${ui.card} flex flex-col gap-2`} data-rule={rule.id}>
              <span className="font-mono text-xs font-semibold text-fb-accent-strong">{t("landing.rules.number", { number: index + 1 })}</span>
              <h3 className="font-display text-base font-semibold text-fb-ink">{t(`rule.${rule.id}`)}</h3>
              <p className="flex-1 text-sm text-fb-muted">{t(rule.bodyKey)}</p>
              <p className="flex flex-wrap items-center gap-2 text-xs text-fb-muted">
                {t("landing.rules.outcome")}
                <StatusBadge kind="match" value={rule.outcome} />
              </p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="steps-title" className="flex flex-col gap-4">
        <h2 id="steps-title" className={ui.sectionTitle}>
          {t("landing.steps.title")}
        </h2>
        <ol className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <li key={step.href} className={`${ui.card} flex flex-col gap-2`}>
              <span className="flex items-center gap-2 text-sm font-semibold text-fb-accent-strong">
                <Icon name={step.icon} />
                {t("landing.steps.number", { number: index + 1 })}
              </span>
              <h3 className="font-display text-lg font-semibold text-fb-ink">
                <Link href={step.href} className={ui.link}>
                  {t(step.titleKey)}
                </Link>
              </h3>
              <p className="text-sm text-fb-muted">{t(step.bodyKey)}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="legend-title" className="flex flex-col gap-4">
        <h2 id="legend-title" className={ui.sectionTitle}>
          {t("landing.legend.title")}
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-fb-lg border border-fb-border bg-fb-surface p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-fb-muted">{t("landing.legend.matchStatus")}</h3>
            <ul className="flex flex-wrap gap-2">
              {MATCH_STATUSES.map((status) => (
                <li key={status}>
                  <StatusBadge kind="match" value={status} />
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-fb-lg border border-fb-border bg-fb-surface p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-fb-muted">{t("landing.legend.movementStatus")}</h3>
            <ul className="flex flex-wrap gap-2">
              {MOVEMENT_STATUSES.map((status) => (
                <li key={status}>
                  <StatusBadge kind="movement" value={status} />
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-fb-lg border border-fb-border bg-fb-surface p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-fb-muted">{t("landing.legend.anomalyType")}</h3>
            <ul className="flex flex-wrap gap-2">
              {ANOMALY_TYPES.map((type) => (
                <li key={type}>
                  <StatusBadge kind="anomaly" value={type} />
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
