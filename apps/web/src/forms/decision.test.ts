import { describe, expect, it } from "vitest";
import { t } from "../i18n/t";
import { issueText } from "./issues";
import {
  REASON_MAX_LENGTH,
  decisionRequestBody,
  decisionsPath,
  explanationsPath,
  isTransientFailure,
  localReasonIssue,
  reasonState,
  samePayload,
  submissionFor,
  type DecisionPayload,
  type DecisionSubmission,
} from "./decision";

describe("localReasonIssue", () => {
  // Regression (FB-PACK-PORT-01): the inline message of a blank or overlong reason was replaced by the
  // generic text of the catalog code REASON_INVALID, so the specific messages were never shown.
  it("gives a blank reason its own message, not the generic catalog text of REASON_INVALID", () => {
    const issue = localReasonIssue(reasonState("   "));
    expect(issue).toBeDefined();
    expect(issue === undefined ? "" : issueText(issue)).toBe(t("review.reasonBlank"));
  });

  it("states how many characters an overlong reason is over", () => {
    const issue = localReasonIssue(reasonState("x".repeat(REASON_MAX_LENGTH + 3)));
    expect(issue === undefined ? "" : issueText(issue)).toBe(t("review.reasonTooLong", { over: 3 }));
  });

  it("returns nothing for a valid reason", () => {
    expect(localReasonIssue(reasonState("looks right"))).toBeUndefined();
  });

  it("points at the reason field of the request body", () => {
    expect(localReasonIssue(reasonState(""))?.path).toBe("body.reason");
  });
});

describe("reasonState", () => {
  it("trims, counts code points and reports a blank reason as invalid", () => {
    const state = reasonState("   ");
    expect(state).toMatchObject({ text: "", length: 0, blank: true, over: 0, valid: false });
  });

  it("counts an emoji as one character", () => {
    expect(reasonState("a😀b").length).toBe(3);
  });

  it("accepts a reason within the limit", () => {
    const state = reasonState("  looks right  ");
    expect(state).toMatchObject({ text: "looks right", blank: false, over: 0, valid: true });
  });

  it("rejects a reason longer than the maximum and reports the overflow", () => {
    const state = reasonState("x".repeat(REASON_MAX_LENGTH + 5));
    expect(state).toMatchObject({ length: REASON_MAX_LENGTH + 5, over: 5, valid: false });
  });

  it("treats exactly the maximum as valid", () => {
    expect(reasonState("y".repeat(REASON_MAX_LENGTH)).valid).toBe(true);
  });
});

const PAYLOAD: DecisionPayload = { kind: "approve", matchId: "MCH-1", reason: "ok", expectedRunVersion: 2 };

describe("samePayload", () => {
  it("is true only when every field is equal", () => {
    expect(samePayload(PAYLOAD, { ...PAYLOAD })).toBe(true);
    expect(samePayload(PAYLOAD, { ...PAYLOAD, reason: "other" })).toBe(false);
    expect(samePayload(PAYLOAD, { ...PAYLOAD, kind: "reject" })).toBe(false);
    expect(samePayload(PAYLOAD, { ...PAYLOAD, expectedRunVersion: 3 })).toBe(false);
  });
});

describe("submissionFor", () => {
  it("keeps the previous key when the payload is unchanged (retry replays the decision)", () => {
    const previous: DecisionSubmission = { payload: PAYLOAD, idempotencyKey: "KEY-1" };
    const next = submissionFor(previous, { ...PAYLOAD }, () => "KEY-2");
    expect(next).toBe(previous);
  });

  it("issues a new key for a different payload", () => {
    const previous: DecisionSubmission = { payload: PAYLOAD, idempotencyKey: "KEY-1" };
    const next = submissionFor(previous, { ...PAYLOAD, reason: "changed" }, () => "KEY-2");
    expect(next.idempotencyKey).toBe("KEY-2");
  });

  it("issues a new key when there is no previous submission", () => {
    expect(submissionFor(undefined, PAYLOAD, () => "KEY-3").idempotencyKey).toBe("KEY-3");
  });
});

describe("isTransientFailure", () => {
  it("treats no response, rate limiting and server errors as transient (reuse the key)", () => {
    for (const status of [0, 429, 500, 503]) expect(isTransientFailure({ status })).toBe(true);
  });

  it("treats definitive client answers as final (new key next time)", () => {
    for (const status of [400, 404, 409]) expect(isTransientFailure({ status })).toBe(false);
  });
});

describe("request bodies and paths", () => {
  it("builds the decision body with the idempotency key", () => {
    const body = decisionRequestBody({ payload: PAYLOAD, idempotencyKey: "KEY" });
    expect(body).toEqual({ kind: "approve", matchId: "MCH-1", reason: "ok", expectedRunVersion: 2, idempotencyKey: "KEY" });
  });

  it("encodes the run ID into the endpoint paths", () => {
    expect(decisionsPath("run/1")).toBe("/api/runs/run%2F1/decisions");
    expect(explanationsPath("run 2")).toBe("/api/runs/run%202/explanations");
  });
});
