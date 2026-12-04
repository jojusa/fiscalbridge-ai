import { describe, expect, it } from "vitest";
import {
  AuditRecordSchema,
  DemoSessionIdSchema,
  IdempotencyRecordSchema,
  SessionRecordSchema,
  validate,
} from "../index.js";

const HASH = "a".repeat(64);

const issueCodes = (result: { ok: boolean; issues?: readonly { code: string }[] }) =>
  result.ok ? [] : (result.issues ?? []).map((issue) => issue.code);

const auditRecord = {
  recordId: "test-record-000000000001",
  timestamp: "2026-01-01T00:00:00.000Z",
  actor: HASH,
  action: "approve_match",
  entityIds: ["run-1", "MATCH-1"],
  runVersion: 3,
  outcomeCode: "OK",
};

describe("DemoSessionIdSchema", () => {
  it("accepts 22-128 URL-safe characters and rejects shorter or other characters", () => {
    expect(validate(DemoSessionIdSchema, "test-session-000000000001").ok).toBe(true);
    expect(validate(DemoSessionIdSchema, "a".repeat(128)).ok).toBe(true);
    expect(issueCodes(validate(DemoSessionIdSchema, "a".repeat(21)))).toEqual(["SESSION_ID_INVALID"]);
    expect(issueCodes(validate(DemoSessionIdSchema, "a".repeat(129)))).toEqual(["SESSION_ID_INVALID"]);
    expect(issueCodes(validate(DemoSessionIdSchema, `${"a".repeat(22)}/`))).toEqual(["SESSION_ID_INVALID"]);
  });
});

describe("AuditRecordSchema", () => {
  it("accepts exactly the Requirement 16.1 fields", () => {
    expect(validate(AuditRecordSchema, auditRecord)).toEqual({ ok: true, value: auditRecord });
  });

  it("rejects extra fields such as a prompt or cookie value", () => {
    expect(validate(AuditRecordSchema, { ...auditRecord, prompt: "secret" }).ok).toBe(false);
  });

  it("requires a session hash actor, a known action and an upper-snake outcome code", () => {
    expect(issueCodes(validate(AuditRecordSchema, { ...auditRecord, actor: "raw-session-id" }))).toEqual(["SHA256_HEX_INVALID"]);
    expect(issueCodes(validate(AuditRecordSchema, { ...auditRecord, action: "drop_table" }))).toEqual(["AUDIT_ACTION_INVALID"]);
    expect(issueCodes(validate(AuditRecordSchema, { ...auditRecord, outcomeCode: "ok" }))).toEqual(["OUTCOME_CODE_INVALID"]);
  });
});

describe("IdempotencyRecordSchema", () => {
  const record = {
    scope: { operation: "manual_decision", runId: "run-1" },
    idempotencyKey: "0b8f2c1e-4d6a-4f3b-9c2d-1e5a7b9c0d1f",
    payloadHash: HASH,
    outcome: { runId: "run-1", runVersion: 4, entityIds: ["MATCH-1"] },
    recordedAt: "2026-01-01T00:00:00.000Z",
  };

  it("accepts run-scoped decisions and session-scoped run creation", () => {
    expect(validate(IdempotencyRecordSchema, record).ok).toBe(true);
    expect(validate(IdempotencyRecordSchema, { ...record, scope: { operation: "create_run" } }).ok).toBe(true);
  });

  it("requires a run ID for a decision scope and none for run creation", () => {
    expect(validate(IdempotencyRecordSchema, { ...record, scope: { operation: "manual_decision" } }).ok).toBe(false);
    expect(validate(IdempotencyRecordSchema, { ...record, scope: { operation: "create_run", runId: "run-1" } }).ok).toBe(false);
  });
});

describe("SessionRecordSchema", () => {
  it("rejects a non-UTC timestamp", () => {
    const session = { sessionId: "test-session-000000000001", createdAt: "2026-01-01T00:00:00.000Z", lastActivityAt: "2026-01-01T00:00:00+01:00" };
    expect(issueCodes(validate(SessionRecordSchema, session))).toEqual(["TIMESTAMP_INVALID"]);
  });
});
