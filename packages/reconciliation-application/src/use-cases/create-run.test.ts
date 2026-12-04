import {
  AuditRecordSchema,
  DEFAULT_CURRENCY_TABLE,
  validate,
  type AuditRecord,
  type IdempotencyRecord,
} from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, ENGINE_VERSION, createDefaultRuleConfig, reconcile } from "@fiscalbridge/reconciliation-core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BANK_HEADER,
  LEDGER_HEADER,
  NOW,
  OTHER_SESSION,
  SCOPE,
  SESSION,
  createHarness,
  importDemo,
  importLines,
  key,
  type RunHarness,
} from "../../test/run-harness.js";
import { MAX_RUNS_PER_SESSION, RUN_CREATION_REPLAYED, createRun, type CreateRunInput } from "./create-run.js";
import { sessionActorHash } from "./session.js";

let h: RunHarness;
let ids: { bankImportId: string; ledgerImportId: string };

beforeEach(async () => {
  h = createHarness();
  ids = await importDemo(h);
});

function input(overrides: Partial<CreateRunInput> = {}): CreateRunInput {
  return { sessionId: SESSION, ...ids, idempotencyKey: key(1), ...overrides };
}

function auditOf(sessionId = SESSION): AuditRecord[] {
  return (h.audit.records.get(sessionId) ?? []).filter((record) => record.action === "create_run");
}

function lastAudit(): AuditRecord {
  const record = auditOf().at(-1);
  if (record === undefined) throw new Error("missing create_run audit record");
  return record;
}

describe("createRun: happy path (Requirements 14.4, 6.15, 16.1)", () => {
  it("reconciles the demo imports into a stored run with Run_Version 0 and audits OK", async () => {
    const created = await createRun(h.runDeps, input());
    if (!created.ok) throw new Error(`unexpected ${created.error}`);
    const { run } = created.value;
    const bank = (await h.imports.get(SESSION, ids.bankImportId))?.importResult;
    const ledger = (await h.imports.get(SESSION, ids.ledgerImportId))?.importResult;
    if (bank === undefined || ledger === undefined) throw new Error("imports missing");

    expect(created.value.created).toBe(true);
    expect(run).toMatchObject({ runVersion: 0, engineVersion: ENGINE_VERSION, accountScopeId: SCOPE, createdAt: NOW });
    expect(run.bankImport).toEqual(bank);
    expect(run.ledgerImport).toEqual(ledger);
    expect(run.ruleConfig).toEqual(DEFAULT_RULE_CONFIG);
    const expected = reconcile(bank.movements, ledger.movements, DEFAULT_RULE_CONFIG, { currencyTable: DEFAULT_CURRENCY_TABLE });
    if (!expected.ok) throw new Error("reconcile failed");
    expect(run.result).toEqual(expected.value);
    expect(Object.keys(run.result.movementStatus)).toHaveLength(bank.movements.length + ledger.movements.length);

    expect(await h.store.runs.get(SESSION, run.runId)).toEqual(run);
    expect(await h.store.idempotency.get(SESSION, { operation: "create_run" }, key(1))).toMatchObject({
      outcome: { runId: run.runId, runVersion: 0, entityIds: [run.runId] },
      recordedAt: NOW,
    });
    expect(lastAudit()).toMatchObject({
      action: "create_run",
      entityIds: [run.runId, ids.bankImportId, ids.ledgerImportId],
      runVersion: 0,
      outcomeCode: "OK",
    });
  });

  it("writes audit records with only the Requirement 16.1 fields and no session ID or movement data", async () => {
    const created = await createRun(h.runDeps, input());
    if (!created.ok) throw new Error("create failed");
    const record = lastAudit();
    expect(Object.keys(record).sort()).toEqual(["action", "actor", "entityIds", "outcomeCode", "recordId", "runVersion", "timestamp"]);
    expect(validate(AuditRecordSchema, record).ok).toBe(true);
    expect(record.actor).toBe(sessionActorHash(SESSION));
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(SESSION);
    expect(serialized).not.toContain("FV-0415");
  });
});

describe("createRun: immutable copies (Requirement 14.4)", () => {
  it("keeps the run unchanged when the stored import or the caller's Rule_Config changes later", async () => {
    const ruleConfig = createDefaultRuleConfig();
    const created = await createRun(h.runDeps, input({ ruleConfig }));
    if (!created.ok) throw new Error("create failed");
    const before = await h.store.runs.get(SESSION, created.value.run.runId);

    const storedImport = h.imports.records.get(SESSION)?.find((record) => record.importId === ids.bankImportId);
    const firstMovement = storedImport?.importResult.movements[0];
    if (firstMovement === undefined) throw new Error("no movement");
    firstMovement.description = "mutated";
    ruleConfig.dateToleranceDays = 9;

    expect(await h.store.runs.get(SESSION, created.value.run.runId)).toEqual(before);
    expect(before?.bankImport.movements[0]?.description).not.toBe("mutated");
    expect(before?.ruleConfig.dateToleranceDays).toBe(3);
  });

  it("leaves an existing run unchanged by later imports", async () => {
    const created = await createRun(h.runDeps, input());
    if (!created.ok) throw new Error("create failed");
    const before = await h.store.runs.get(SESSION, created.value.run.runId);
    await importLines(h, "bank", [BANK_HEADER, "2026-01-08,1.00,NEW-1,Later import"]);
    expect(await h.store.runs.get(SESSION, created.value.run.runId)).toEqual(before);
  });
});

describe("createRun: idempotency (Requirement 15.6)", () => {
  it("replays the existing run for the same key and payload, without a second run", async () => {
    const first = await createRun(h.runDeps, input());
    // Sending the default Rule_Config explicitly is the same payload as omitting it.
    const second = await createRun(h.runDeps, input({ ruleConfig: createDefaultRuleConfig() }));
    if (!first.ok || !second.ok) throw new Error("create failed");
    expect(second.value.created).toBe(false);
    expect(second.value.run).toEqual(first.value.run);
    expect(await h.store.runs.count(SESSION)).toBe(1);
    expect(auditOf().map((record) => record.outcomeCode)).toEqual(["OK", RUN_CREATION_REPLAYED]);
    expect(lastAudit().entityIds[0]).toBe(first.value.run.runId);
  });

  it("returns IDEMPOTENCY_KEY_CONFLICT for the same key with a different payload", async () => {
    await createRun(h.runDeps, input());
    const ruleConfig = { ...createDefaultRuleConfig(), dateToleranceDays: 5 };
    expect(await createRun(h.runDeps, input({ ruleConfig }))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    const swapped = await importLines(h, "ledger", [LEDGER_HEADER, "2026-01-08,1.00,,X-1,Other ledger"]);
    expect(await createRun(h.runDeps, input({ ledgerImportId: swapped }))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await h.store.runs.count(SESSION)).toBe(1);
    expect(lastAudit().outcomeCode).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });

  it("creates one run when the same request arrives twice concurrently", async () => {
    const [a, b] = await Promise.all([createRun(h.runDeps, input()), createRun(h.runDeps, input())]);
    if (!a.ok || !b.ok) throw new Error("create failed");
    expect([a.value.created, b.value.created].sort()).toEqual([false, true]);
    expect(a.value.run.runId).toBe(b.value.run.runId);
    expect(await h.store.runs.count(SESSION)).toBe(1);
  });

  it("re-reads the key when a concurrent request stored it first (IDEMPOTENCY_KEY_REUSED)", async () => {
    h.store.beforeCreate = (sessionId, creation) => {
      h.store.beforeCreate = undefined;
      const keys = h.store.idempotencyBySession.get(sessionId) ?? new Map<string, IdempotencyRecord>();
      keys.set(JSON.stringify(["create_run", key(1)]), { ...creation.idempotency, payloadHash: "0".repeat(64) });
      h.store.idempotencyBySession.set(sessionId, keys);
    };
    expect(await createRun(h.runDeps, input())).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await h.store.runs.count(SESSION)).toBe(0);
  });

  it("scopes keys to the Demo_Session", async () => {
    const other = await importDemo(h, { sessionId: OTHER_SESSION });
    const mine = await createRun(h.runDeps, input());
    const theirs = await createRun(h.runDeps, input({ sessionId: OTHER_SESSION, ...other }));
    expect(mine.ok && mine.value.created).toBe(true);
    expect(theirs.ok && theirs.value.created).toBe(true);
  });
});

describe("createRun: import checks (Requirements 6.21, 14.3)", () => {
  it("returns ACCOUNT_SCOPE_MISMATCH and creates no run when the scopes differ", async () => {
    const other = await importDemo(h, { ledgerScope: "DEMO-ACC-002" });
    expect(await createRun(h.runDeps, input({ ledgerImportId: other.ledgerImportId }))).toEqual({
      ok: false,
      error: "ACCOUNT_SCOPE_MISMATCH",
    });
    expect(await h.store.runs.count(SESSION)).toBe(0);
    expect(lastAudit()).toMatchObject({ outcomeCode: "ACCOUNT_SCOPE_MISMATCH", entityIds: [ids.bankImportId, other.ledgerImportId] });
    expect(lastAudit().runVersion).toBeUndefined();
  });

  it("returns IMPORT_NOT_FOUND for an unknown import and for another session's import", async () => {
    expect(await createRun(h.runDeps, input({ bankImportId: "t-record-999999999999" }))).toEqual({ ok: false, error: "IMPORT_NOT_FOUND" });
    const other = await importDemo(h, { sessionId: OTHER_SESSION });
    expect(await createRun(h.runDeps, input({ bankImportId: other.bankImportId, idempotencyKey: key(2) }))).toEqual({
      ok: false,
      error: "IMPORT_NOT_FOUND",
    });
    expect(await h.store.runs.count(SESSION)).toBe(0);
  });

  it("returns IMPORT_SOURCE_MISMATCH when the imports are swapped", async () => {
    expect(
      await createRun(h.runDeps, input({ bankImportId: ids.ledgerImportId, ledgerImportId: ids.bankImportId })),
    ).toEqual({ ok: false, error: "IMPORT_SOURCE_MISMATCH" });
  });
});

describe("createRun: input validation (Requirement 3.6)", () => {
  it("validates the session ID without auditing", async () => {
    expect(await createRun(h.runDeps, input({ sessionId: "bad id" }))).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(auditOf()).toEqual([]);
  });

  it("validates the Idempotency_Key, import IDs and Rule_Config, auditing each failure", async () => {
    expect(await createRun(h.runDeps, input({ idempotencyKey: "not-a-uuid" }))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_INVALID" });
    expect(await createRun(h.runDeps, input({ bankImportId: "bad id" }))).toEqual({ ok: false, error: "IMPORT_ID_INVALID" });
    const outOfRange = { ...createDefaultRuleConfig(), dateToleranceDays: 40 };
    expect(await createRun(h.runDeps, input({ ruleConfig: outOfRange }))).toEqual({ ok: false, error: "RULE_CONFIG_INVALID" });
    const unknownCurrency = { ...createDefaultRuleConfig(), feeMaxAmount: { XAU: 1n } };
    expect(await createRun(h.runDeps, input({ ruleConfig: unknownCurrency }))).toEqual({ ok: false, error: "RULE_CONFIG_INVALID" });
    expect(auditOf().map((record) => record.outcomeCode)).toEqual([
      "IDEMPOTENCY_KEY_INVALID",
      "IMPORT_ID_INVALID",
      "RULE_CONFIG_INVALID",
      "RULE_CONFIG_INVALID",
    ]);
    expect(await h.store.runs.count(SESSION)).toBe(0);
  });

  it("returns SESSION_NOT_FOUND for an unknown session", async () => {
    expect(await createRun(h.runDeps, input({ sessionId: "s-session-999999999999" }))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });
});

describe("createRun: limits (Requirements 14.7, 14.9)", () => {
  it(`returns SESSION_LIMIT_EXCEEDED after ${String(MAX_RUNS_PER_SESSION)} runs and still replays an existing key`, async () => {
    for (let index = 1; index <= MAX_RUNS_PER_SESSION; index += 1) {
      expect((await createRun(h.runDeps, input({ idempotencyKey: key(index) }))).ok).toBe(true);
    }
    const next = key(MAX_RUNS_PER_SESSION + 1);
    expect(await createRun(h.runDeps, input({ idempotencyKey: next }))).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(await h.store.runs.count(SESSION)).toBe(MAX_RUNS_PER_SESSION);
    expect(lastAudit().outcomeCode).toBe("SESSION_LIMIT_EXCEEDED");
    const replay = await createRun(h.runDeps, input({ idempotencyKey: key(1) }));
    expect(replay.ok && replay.value.created).toBe(false);
  });

  it("honours a configured run limit", async () => {
    expect((await createRun(h.runDeps, input(), { maxRunsPerSession: 1 })).ok).toBe(true);
    expect(await createRun(h.runDeps, input({ idempotencyKey: key(2) }), { maxRunsPerSession: 1 })).toEqual({
      ok: false,
      error: "SESSION_LIMIT_EXCEEDED",
    });
  });

  it("passes CAPACITY_EXCEEDED through, audits it and stores nothing", async () => {
    h.store.maxStoredMovements = 10;
    expect(await createRun(h.runDeps, input())).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await h.store.runs.count(SESSION)).toBe(0);
    expect(await h.store.idempotency.get(SESSION, { operation: "create_run" }, key(1))).toBeUndefined();
    expect(lastAudit().outcomeCode).toBe("CAPACITY_EXCEEDED");
  });
});
