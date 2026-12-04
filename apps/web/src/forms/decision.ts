import { MAX_REASON_LENGTH } from "@fiscalbridge/financial-contracts";
import type { ApiFailure } from "../client/api";
import { t } from "../i18n/t";
import type { FieldIssue } from "./issues";

/*
 * Manual review form logic (Requirements 9.1, 9.2, 9.5, 9.8, 8.11), kept out
 * of the React component so it can be unit tested.
 *
 * Reason: the text is trimmed before sending; the length counts Unicode code
 * points (`Array.from`), as `ReasonSchema` does on the server. The server
 * still validates every decision; this check only gives immediate feedback.
 *
 * Idempotency_Key: one key per logical decision. A retry of the same payload
 * after a transient failure (no response, 429 or 5xx) reuses the key, so a
 * decision that did reach the server is replayed instead of applied twice
 * (Requirement 9.2). Any other payload, or a retry after a definitive answer,
 * gets a new key.
 */

export const REASON_MAX_LENGTH = MAX_REASON_LENGTH;

export type DecisionKind = "approve" | "reject" | "reverse";

export interface ReasonState {
  /** The text that will be sent. */
  readonly text: string;
  /** Code points of `text`. */
  readonly length: number;
  readonly max: number;
  readonly blank: boolean;
  /** Code points above the maximum (0 when within it). */
  readonly over: number;
  readonly valid: boolean;
}

export function reasonState(input: string): ReasonState {
  const text = input.trim();
  const length = Array.from(text).length;
  const over = Math.max(0, length - REASON_MAX_LENGTH);
  const blank = length === 0;
  return { text, length, max: REASON_MAX_LENGTH, blank, over, valid: !blank && over === 0 };
}

/**
 * The inline issue for an invalid reason, or undefined for a valid one. The codes
 * `REASON_BLANK` and `REASON_TOO_LONG` are client-side codes with no catalog entry,
 * so `issueText` shows the specific message. The server's `REASON_INVALID` has a
 * generic catalog text that would otherwise replace it.
 */
export function localReasonIssue(state: ReasonState): FieldIssue | undefined {
  if (state.valid) return undefined;
  return state.blank
    ? { path: "body.reason", code: "REASON_BLANK", message: t("review.reasonBlank") }
    : { path: "body.reason", code: "REASON_TOO_LONG", message: t("review.reasonTooLong", { over: state.over }) };
}

export interface DecisionPayload {
  readonly kind: DecisionKind;
  readonly matchId: string;
  readonly reason: string;
  readonly expectedRunVersion: number;
}

export interface DecisionSubmission {
  readonly payload: DecisionPayload;
  readonly idempotencyKey: string;
}

export function samePayload(a: DecisionPayload, b: DecisionPayload): boolean {
  return a.kind === b.kind && a.matchId === b.matchId && a.reason === b.reason && a.expectedRunVersion === b.expectedRunVersion;
}

/** The submission for `payload`: the unfinished `previous` one when its payload is equal, else a new key. */
export function submissionFor(previous: DecisionSubmission | undefined, payload: DecisionPayload, newKey: () => string): DecisionSubmission {
  return previous !== undefined && samePayload(previous.payload, payload) ? previous : { payload, idempotencyKey: newKey() };
}

/** True when the server may not have answered definitively, so a retry must reuse the key. */
export function isTransientFailure(error: Pick<ApiFailure, "status">): boolean {
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

/** JSON body of `POST /api/runs/:runId/decisions`. */
export function decisionRequestBody(submission: DecisionSubmission): DecisionPayload & { readonly idempotencyKey: string } {
  const { kind, matchId, reason, expectedRunVersion } = submission.payload;
  return { kind, matchId, reason, expectedRunVersion, idempotencyKey: submission.idempotencyKey };
}

/** Same-origin path of the decision endpoint of a run. */
export function decisionsPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/decisions`;
}

/** Same-origin path of the explanation endpoint of a run. */
export function explanationsPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/explanations`;
}
