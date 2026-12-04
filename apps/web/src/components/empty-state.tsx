// Empty state (Requirement 11.5): shown instead of any figures while the
// Demo_Session has no Reconciliation_Run. `RunEmptyState` is the standard
// version for screens that need a run (dashboard, reconciled, pending,
// anomalies, review, export): start the instant demo or import files.

import Link from "next/link";
import type { ReactNode } from "react";
import { t } from "../i18n/t";
import { Icon, type IconName } from "./icons";
import { TryDemoButton } from "./try-demo-button";
import { ui } from "./ui";

export interface EmptyStateProps {
  readonly title: string;
  readonly description: string;
  readonly icon?: IconName;
  /** Calls to action (buttons or links). */
  readonly actions?: ReactNode;
  /** Heading level of the title; pages that already have an h1 pass 2. */
  readonly headingLevel?: 1 | 2;
  /** DOM id of the title (unique per page). */
  readonly titleId?: string;
}

export function EmptyState({ title, description, icon = "circle-dashed", actions, headingLevel = 2, titleId = "empty-state-title" }: EmptyStateProps) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <section
      aria-labelledby={titleId}
      data-testid="empty-state"
      className="flex flex-col items-start gap-4 rounded-fb-lg border border-dashed border-fb-border-strong bg-fb-surface p-6 sm:p-8"
    >
      <span className="inline-flex size-10 items-center justify-center rounded-full bg-tone-teal-bg text-tone-teal-fg">
        <Icon name={icon} />
      </span>
      <Heading id={titleId} className={ui.sectionTitle}>
        {title}
      </Heading>
      <p className={ui.lead}>{description}</p>
      {actions === undefined ? null : <div className="flex flex-wrap items-start gap-3">{actions}</div>}
    </section>
  );
}

export interface RunEmptyStateProps {
  readonly headingLevel?: 1 | 2;
}

/** Empty state for screens that show a Reconciliation_Run. */
export function RunEmptyState({ headingLevel = 2 }: RunEmptyStateProps) {
  return (
    <EmptyState
      headingLevel={headingLevel}
      title={t("emptyRun.title")}
      description={t("emptyRun.description")}
      actions={
        <>
          <TryDemoButton />
          <Link href="/import/bank" className={ui.buttonSecondary}>
            {t("emptyRun.importFiles")}
          </Link>
        </>
      }
    />
  );
}
