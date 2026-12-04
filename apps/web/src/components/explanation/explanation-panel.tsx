"use client";

// Explanation panel (Requirements 10.12, 10.8, 17.5; design §7). The user picks
// one anomaly and asks for its explanation (POST /api/runs/:runId/explanations,
// 5 per minute per session). The answer is validated with the Explanation
// contract and rendered as text only: the source label (AI-generated,
// Simulated AI or Deterministic), the fallback reason when a generative answer
// was discarded, the summary, verified facts, hypotheses with the uncertainty,
// recommended Review_Actions and the cited movements, in visually separate
// sections. Explanations are read-only annotations: nothing here changes a
// match or calls a decision endpoint.

import type { AnomalyType } from "@fiscalbridge/financial-contracts";
import { useId, useState } from "react";
import { clientFailure, postJson, type ApiFailure } from "../../client/api";
import { readExplanationAnswer, type ExplanationAnswer } from "../../client/explanation";
import { explanationsPath } from "../../forms/decision";
import { abbreviateId } from "../../format/identifier";
import { codeMessage, t } from "../../i18n/t";
import { ApiErrorAlert } from "../api-error-alert";
import { Icon } from "../icons";
import { IdChip } from "../id-chip";
import { StatusBadge } from "../status-badge";
import { TableScroll } from "../table-scroll";
import { ui } from "../ui";

export interface ExplainableAnomaly {
  readonly anomalyId: string;
  readonly type: AnomalyType;
}

export interface ExplanationPanelProps {
  /** DOM id of the panel (`explanation` on the match detail screen). */
  readonly id: string;
  readonly runId: string;
  /** Anomalies that can be explained here; one entry hides the selector. */
  readonly anomalies: readonly ExplainableAnomaly[];
  /** Anomaly selected first (must be one of `anomalies`). */
  readonly initialAnomalyId?: string;
  /** Panel title; defaults to "Explanation". */
  readonly title?: string;
  /** Heading level of the title. */
  readonly headingLevel?: PanelLevel;
}

type PanelState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading"; readonly anomalyId: string }
  | { readonly phase: "done"; readonly answer: ExplanationAnswer }
  | { readonly phase: "failed"; readonly anomalyId: string; readonly error: ApiFailure };

function anomalyLabel(anomaly: ExplainableAnomaly): string {
  return t("explanation.anomalyOption", { label: t(`anomalyType.${anomaly.type}`), anomalyId: abbreviateId(anomaly.anomalyId) });
}

type PanelLevel = 2 | 3 | 4;
type HeadingTag = "h2" | "h3" | "h4" | "h5" | "h6";

const HEADINGS: Readonly<Record<PanelLevel, readonly [HeadingTag, HeadingTag, HeadingTag]>> = {
  2: ["h2", "h3", "h4"],
  3: ["h3", "h4", "h5"],
  4: ["h4", "h5", "h6"],
};

interface ExplanationResultProps {
  readonly answer: ExplanationAnswer;
  readonly titleId: string;
  /** Heading level of the panel title; the result nests one and two levels below it. */
  readonly panelLevel: PanelLevel;
}

function ExplanationResult({ answer, titleId, panelLevel }: ExplanationResultProps) {
  const { explanation } = answer;
  const [, ResultHeading, SectionHeading] = HEADINGS[panelLevel];
  return (
    <article aria-labelledby={titleId} className="flex flex-col gap-4" data-testid="explanation-result" data-source={answer.source}>
      <header className="flex flex-col gap-2">
        <ResultHeading id={titleId} className="font-display text-lg font-semibold text-fb-ink">
          {t("explanation.resultTitle", { label: t(`anomalyType.${explanation.anomalyType}`) })}
        </ResultHeading>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-fb-muted">{t("explanation.source")}</span>
          <span data-testid="explanation-source">
            <StatusBadge kind="explanation" value={answer.source} />
          </span>
        </p>
        {answer.fallbackReason === undefined ? null : (
          <p
            className="rounded-fb-md border border-tone-amber-border bg-tone-amber-bg px-3 py-2 text-sm text-tone-amber-fg"
            data-testid="explanation-fallback"
            data-fallback-reason={answer.fallbackReason}
          >
            <span className="font-semibold">{t("explanation.fallbackTitle")}: </span>
            {codeMessage(answer.fallbackReason)} <span className="font-mono text-xs">({answer.fallbackReason})</span>
          </p>
        )}
      </header>

      <section aria-labelledby={`${titleId}-summary`} className="flex flex-col gap-1">
        <SectionHeading id={`${titleId}-summary`} className="font-semibold text-fb-ink">
          {t("explanation.summary")}
        </SectionHeading>
        <p className="break-words whitespace-pre-line" data-testid="explanation-summary">
          {explanation.summary}
        </p>
      </section>

      <section
        aria-labelledby={`${titleId}-facts`}
        className="flex flex-col gap-2 rounded-fb-md border border-tone-blue-border bg-tone-blue-bg/40 p-3"
        data-testid="explanation-facts"
      >
        <SectionHeading id={`${titleId}-facts`} className="flex items-center gap-2 font-semibold text-tone-blue-fg">
          <Icon name="shield" />
          {t("explanation.facts")}
        </SectionHeading>
        <p className={ui.hint}>{t("explanation.factsHint")}</p>
        {explanation.verifiedFacts.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("explanation.noFacts")}</p>
        ) : (
          <TableScroll label={t("explanation.factsCaption")}>
            <table className={ui.table}>
              <caption className="sr-only">{t("explanation.factsCaption")}</caption>
              <thead>
                <tr>
                  <th scope="col" className={ui.th}>
                    {t("explanation.fact.subject")}
                  </th>
                  <th scope="col" className={ui.th}>
                    {t("explanation.fact.field")}
                  </th>
                  <th scope="col" className={ui.th}>
                    {t("explanation.fact.value")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {explanation.verifiedFacts.map((fact, index) => (
                  <tr key={`${fact.movementId ?? "evidence"}-${fact.field}-${String(index)}`}>
                    <td className={`${ui.td} max-w-48`}>
                      {fact.movementId === undefined ? <span className="font-mono text-xs">{t("explanation.fact.evidence")}</span> : <IdChip id={fact.movementId} kind="movement" />}
                    </td>
                    <td className={`${ui.td} font-mono text-xs break-all`}>{fact.field}</td>
                    <td className={`${ui.td} break-words`}>
                      <span className="font-mono">{fact.value}</span>
                      {fact.currency === undefined ? null : <span className="ml-1 text-xs text-fb-muted">{fact.currency}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>

      <section
        aria-labelledby={`${titleId}-hypotheses`}
        className="flex flex-col gap-2 rounded-fb-md border border-dashed border-tone-violet-border bg-tone-violet-bg/40 p-3"
        data-testid="explanation-hypotheses"
      >
        <SectionHeading id={`${titleId}-hypotheses`} className="flex flex-wrap items-center gap-2 font-semibold text-tone-violet-fg">
          <Icon name="flask" />
          {t("explanation.hypotheses")}
          <span className="rounded-full border border-tone-violet-border bg-fb-surface px-2 py-0.5 text-xs font-medium" data-testid="explanation-uncertainty">
            {t("explanation.uncertainty", { level: t(`uncertainty.${explanation.uncertainty}`) })}
          </span>
        </SectionHeading>
        <p className={ui.hint}>{t("explanation.hypothesesHint")}</p>
        {explanation.hypotheses.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("explanation.noHypotheses")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {explanation.hypotheses.map((hypothesis, index) => (
              <li key={String(index)} className="flex flex-col gap-1 text-sm">
                <span className="self-start rounded-fb-sm border border-tone-violet-border bg-fb-surface px-1.5 py-0.5 text-xs font-semibold text-tone-violet-fg">
                  {t("explanation.hypothesisLabel")}
                </span>
                <span className="break-words whitespace-pre-line">{hypothesis.text}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${titleId}-actions`} className="flex flex-col gap-2" data-testid="explanation-recommendations">
        <SectionHeading id={`${titleId}-actions`} className="font-semibold text-fb-ink">
          {t("explanation.recommendations")}
        </SectionHeading>
        {explanation.recommendations.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("explanation.noRecommendations")}</p>
        ) : (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {explanation.recommendations.map((action) => (
              <li key={action} data-review-action={action}>
                {t(`reviewAction.${action}`)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${titleId}-cited`} className="flex flex-col gap-1">
        <SectionHeading id={`${titleId}-cited`} className="text-sm font-semibold text-fb-muted">
          {t("explanation.cited")}
        </SectionHeading>
        {explanation.citedMovementIds.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("explanation.noCited")}</p>
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {explanation.citedMovementIds.map((id) => (
              <li key={id}>
                <IdChip id={id} kind="movement" />
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

export function ExplanationPanel({ id, runId, anomalies, initialAnomalyId, title, headingLevel = 2 }: ExplanationPanelProps) {
  const baseId = useId();
  const selectId = `${baseId}-anomaly`;
  const statusId = `${baseId}-status`;
  const titleId = `${id}-title`;
  const first = anomalies.find((anomaly) => anomaly.anomalyId === initialAnomalyId) ?? anomalies[0];
  const [selectedId, setSelectedId] = useState<string | undefined>(first?.anomalyId);
  const [state, setState] = useState<PanelState>({ phase: "idle" });
  const [Heading] = HEADINGS[headingLevel];
  const selected = anomalies.find((anomaly) => anomaly.anomalyId === selectedId);
  const busy = state.phase === "loading";

  async function explain(anomalyId: string): Promise<void> {
    setState({ phase: "loading", anomalyId });
    const outcome = await postJson<unknown>(explanationsPath(runId), { anomalyId });
    if (!outcome.ok) {
      setState({ phase: "failed", anomalyId, error: outcome.error });
      return;
    }
    const answer = readExplanationAnswer(outcome.body);
    if (answer === undefined || answer.anomalyId !== anomalyId) {
      setState({ phase: "failed", anomalyId, error: clientFailure("RESPONSE_INVALID") });
      return;
    }
    setState({ phase: "done", answer });
  }

  const shownAnswer = state.phase === "done" && state.answer.anomalyId === selectedId ? state.answer : undefined;
  const shownError = state.phase === "failed" && state.anomalyId === selectedId ? state.error : undefined;

  return (
    <section id={id} aria-labelledby={titleId} className={`${ui.card} flex scroll-mt-4 flex-col gap-4`} data-testid="explanation-panel">
      <Heading id={titleId} className={headingLevel === 2 ? ui.sectionTitle : "font-display text-lg font-semibold text-fb-ink"}>
        {title ?? t("explanation.title")}
      </Heading>
      <p className={ui.hint}>{t("explanation.lead")}</p>

      {selected === undefined ? (
        <p className="text-fb-muted" data-testid="explanation-none">
          {t("explanation.noAnomalies")}
        </p>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          {anomalies.length > 1 ? (
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor={selectId} className={ui.label}>
                {t("explanation.anomaly")}
              </label>
              <select
                id={selectId}
                className={ui.input}
                value={selected.anomalyId}
                disabled={busy}
                onChange={(event) => {
                  setSelectedId(event.target.value);
                }}
                data-testid="explanation-anomaly-select"
              >
                {anomalies.map((anomaly) => (
                  <option key={anomaly.anomalyId} value={anomaly.anomalyId}>
                    {anomalyLabel(anomaly)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <button
            type="button"
            className={ui.buttonPrimary}
            disabled={busy}
            aria-describedby={statusId}
            // While loading, the visible text is "Explaining…"; the name then follows it (WCAG 2.5.3 Label in Name).
            aria-label={busy ? undefined : t("explanation.explainAria", { label: t(`anomalyType.${selected.type}`), anomalyId: abbreviateId(selected.anomalyId) })}
            data-testid="explain-button"
            onClick={() => {
              void explain(selected.anomalyId);
            }}
          >
            {busy ? t("explanation.loading") : t("explanation.explain")}
          </button>
        </div>
      )}

      <p id={statusId} role="status" className="text-sm text-fb-muted">
        {busy ? t("explanation.loadingStatus") : shownAnswer === undefined ? "" : t("explanation.ready")}
      </p>

      {shownError === undefined ? null : (
        <ApiErrorAlert error={shownError} {...(shownError.code === "RATE_LIMIT_EXCEEDED" ? { hint: t("explanation.rateLimitHint") } : {})} />
      )}
      {shownAnswer === undefined ? null : <ExplanationResult answer={shownAnswer} titleId={`${id}-result`} panelLevel={headingLevel} />}
    </section>
  );
}
