"use client";

// Manual decision form (Requirements 9.1, 9.2, 9.5, 9.6, 9.8, 8.11, 8.12).
//
// The user writes a reason (1 to 500 characters after trimming, live counter)
// and picks one of the decisions the Match_Status allows (`allowedDecisions`
// from the use case view). Approve and reject are sent at once. Reverse needs
// an explicit confirmation step that states the consequences (Requirement
// 9.6). Every request carries the Run_Version the page was rendered with and
// an Idempotency_Key per logical decision (see `forms/decision.ts`). The
// server decides; on success the page data is refreshed from the server, on
// VERSION_CONFLICT the user is offered a reload. Validation errors show their
// codes and field paths.

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { newIdempotencyKey, postJson, type ApiFailure } from "../../client/api";
import {
  decisionRequestBody,
  decisionsPath,
  isTransientFailure,
  localReasonIssue,
  reasonState,
  submissionFor,
  type DecisionKind,
  type DecisionSubmission,
} from "../../forms/decision";
import { issuesAt } from "../../forms/issues";
import { t } from "../../i18n/t";
import { ApiErrorAlert } from "../api-error-alert";
import { FieldIssues } from "../field-issues";
import { ui } from "../ui";

export interface DecisionFormProps {
  readonly runId: string;
  readonly matchId: string;
  /** Run_Version of the loaded data: the expected Run_Version of the decision. */
  readonly runVersion: number;
  readonly allowedDecisions: readonly DecisionKind[];
}

interface DecisionAnswer {
  readonly runVersion: number;
  readonly replayed: boolean;
}

type Outcome =
  | { readonly kind: "success"; readonly decision: DecisionKind; readonly runVersion: number; readonly replayed: boolean }
  | { readonly kind: "error"; readonly error: ApiFailure };

const SUCCESS_KEYS = {
  approve: "review.success.approve",
  reject: "review.success.reject",
  reverse: "review.success.reverse",
} as const;

function readDecisionAnswer(body: unknown): DecisionAnswer | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { runVersion, replayed } = body as Record<string, unknown>;
  return typeof runVersion === "number" && Number.isInteger(runVersion) && typeof replayed === "boolean" ? { runVersion, replayed } : undefined;
}

export function DecisionForm({ runId, matchId, runVersion, allowedDecisions }: DecisionFormProps) {
  const router = useRouter();
  const baseId = useId();
  const reasonId = `${baseId}-reason`;
  const hintId = `${baseId}-reason-hint`;
  const counterId = `${baseId}-reason-counter`;
  const reasonIssuesId = `${baseId}-reason-issues`;
  const confirmTitleId = `${baseId}-confirm-title`;
  const confirmBodyId = `${baseId}-confirm-body`;
  const statusId = `${baseId}-status`;

  const [reason, setReason] = useState("");
  const [showReasonError, setShowReasonError] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const pending = useRef<DecisionSubmission | undefined>(undefined);

  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef<HTMLHeadingElement>(null);
  const reverseRef = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const focusOutcome = useRef(false);
  const focusReverse = useRef(false);

  const state = reasonState(reason);
  const serverReasonIssues = outcome?.kind === "error" ? issuesAt(outcome.error.issues, "body.reason") : [];
  const localIssue = showReasonError ? localReasonIssue(state) : undefined;
  const localReasonIssues = localIssue === undefined ? [] : [localIssue];
  // Local messages are specific; server issues use the catalog text of their code.
  const reasonIssues = localReasonIssues.length > 0 ? localReasonIssues : serverReasonIssues;
  const reasonInvalid = reasonIssues.length > 0;

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
    // After "Cancel" the reverse button is rendered again; focus returns to it so keyboard users keep their place.
    else if (focusReverse.current) {
      focusReverse.current = false;
      reverseRef.current?.focus();
    }
  }, [confirming]);

  useEffect(() => {
    if (outcome !== undefined && focusOutcome.current) {
      focusOutcome.current = false;
      outcomeRef.current?.focus();
    }
  }, [outcome]);

  function checkReason(): boolean {
    if (state.valid) return true;
    setShowReasonError(true);
    reasonRef.current?.focus();
    return false;
  }

  async function submit(kind: DecisionKind): Promise<void> {
    if (!checkReason()) return;
    const submission = submissionFor(pending.current, { kind, matchId, reason: state.text, expectedRunVersion: runVersion }, newIdempotencyKey);
    pending.current = submission;
    setBusy(true);
    setConfirming(false);
    const answer = await postJson<unknown>(decisionsPath(runId), decisionRequestBody(submission));
    setBusy(false);
    focusOutcome.current = true;
    if (!answer.ok) {
      // Keep the key only when the server may not have answered (retry → replay).
      if (!isTransientFailure(answer.error)) pending.current = undefined;
      setOutcome({ kind: "error", error: answer.error });
      return;
    }
    pending.current = undefined;
    const read = readDecisionAnswer(answer.body);
    setOutcome({ kind: "success", decision: kind, runVersion: read?.runVersion ?? runVersion, replayed: read?.replayed ?? false });
    setReason("");
    setShowReasonError(false);
    // Fetch the new state (statuses, Run_Version, history) from the server.
    router.refresh();
  }

  function reload(): void {
    setOutcome(undefined);
    router.refresh();
  }

  if (allowedDecisions.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {outcome === undefined ? null : <OutcomeMessage outcome={outcome} outcomeRef={outcomeRef} onReload={reload} />}
        <p className="text-fb-muted" data-testid="no-decisions">
          {t("review.noActions")}
        </p>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      aria-busy={busy}
      data-testid="decision-form"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={reasonId} className={ui.label}>
          {t("review.reason")}
        </label>
        <textarea
          id={reasonId}
          ref={reasonRef}
          name="reason"
          rows={3}
          className={ui.input}
          value={reason}
          disabled={busy}
          aria-invalid={reasonInvalid}
          aria-describedby={[hintId, counterId, reasonInvalid ? reasonIssuesId : undefined].filter((value) => value !== undefined).join(" ")}
          data-testid="decision-reason"
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
        <p id={hintId} className={ui.hint}>
          {t("review.reasonHint")}
        </p>
        <p id={counterId} className={`text-xs ${state.over > 0 ? "font-semibold text-fb-danger" : "text-fb-muted"}`} data-testid="decision-reason-counter">
          {t("review.reasonCounter", { count: state.length, max: state.max })}
        </p>
        <FieldIssues id={reasonIssuesId} issues={reasonIssues} />
      </div>

      <p className={ui.hint}>{t("review.expectedVersion", { version: runVersion })}</p>

      {confirming ? (
        <div
          role="alertdialog"
          aria-labelledby={confirmTitleId}
          aria-describedby={confirmBodyId}
          className="flex flex-col gap-3 rounded-fb-md border border-tone-violet-border bg-tone-violet-bg p-4 text-tone-violet-fg"
          data-testid="reverse-confirmation"
        >
          <h3 id={confirmTitleId} ref={confirmRef} tabIndex={-1} className="font-semibold">
            {t("review.confirmTitle")}
          </h3>
          <ul id={confirmBodyId} className="flex list-disc flex-col gap-1 pl-5 text-sm">
            <li>{t("review.confirmBody.status")}</li>
            <li>{t("review.confirmBody.restore")}</li>
            <li>{t("review.confirmBody.keep")}</li>
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={ui.buttonPrimary}
              disabled={busy}
              data-testid="confirm-reverse"
              onClick={() => {
                void submit("reverse");
              }}
            >
              {t("review.confirmReverse")}
            </button>
            <button
              type="button"
              className={ui.buttonSecondary}
              disabled={busy}
              data-testid="cancel-reverse"
              onClick={() => {
                focusReverse.current = true;
                setConfirming(false);
              }}
            >
              {t("review.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {allowedDecisions.includes("approve") ? (
            <button
              type="button"
              className={ui.buttonPrimary}
              disabled={busy}
              aria-describedby={statusId}
              data-testid="decision-approve"
              onClick={() => {
                void submit("approve");
              }}
            >
              {t("review.approve")}
            </button>
          ) : null}
          {allowedDecisions.includes("reject") ? (
            <button
              type="button"
              className={ui.buttonSecondary}
              disabled={busy}
              aria-describedby={statusId}
              data-testid="decision-reject"
              onClick={() => {
                void submit("reject");
              }}
            >
              {t("review.reject")}
            </button>
          ) : null}
          {allowedDecisions.includes("reverse") ? (
            <button
              type="button"
              ref={reverseRef}
              className={ui.buttonSecondary}
              disabled={busy}
              aria-describedby={statusId}
              data-testid="decision-reverse"
              onClick={() => {
                if (checkReason()) setConfirming(true);
              }}
            >
              {t("review.reverse")}
            </button>
          ) : null}
        </div>
      )}

      <p id={statusId} role="status" className="text-sm text-fb-muted">
        {busy ? t("review.submitting") : ""}
      </p>

      {outcome === undefined ? null : <OutcomeMessage outcome={outcome} outcomeRef={outcomeRef} onReload={reload} />}
    </form>
  );
}

interface OutcomeMessageProps {
  readonly outcome: Outcome;
  readonly outcomeRef: RefObject<HTMLDivElement | null>;
  readonly onReload: () => void;
}

function OutcomeMessage({ outcome, outcomeRef, onReload }: OutcomeMessageProps) {
  if (outcome.kind === "success") {
    return (
      <div
        ref={outcomeRef}
        tabIndex={-1}
        role="status"
        className="flex flex-col gap-1 rounded-fb-md border border-tone-verdant-border bg-tone-verdant-bg px-4 py-3 text-tone-verdant-fg"
        data-testid="decision-success"
        data-decision={outcome.decision}
      >
        <p className="font-semibold">{t(SUCCESS_KEYS[outcome.decision], { version: outcome.runVersion })}</p>
        {outcome.replayed ? <p className="text-sm">{t("review.replayed")}</p> : null}
      </div>
    );
  }
  const conflict = outcome.error.code === "VERSION_CONFLICT";
  return (
    <div ref={outcomeRef} tabIndex={-1} className="flex flex-col gap-2" data-testid="decision-error" data-code={outcome.error.code}>
      <ApiErrorAlert error={outcome.error} {...(conflict ? { hint: t("review.versionConflictHint") } : {})} />
      {conflict ? (
        <button type="button" className={`${ui.buttonSecondary} self-start`} onClick={onReload} data-testid="decision-reload">
          {t("review.reload")}
        </button>
      ) : null}
    </div>
  );
}
