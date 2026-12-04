import { AuditRecordSchema, sha256Hex, validate, type AuditRecord, type ImportProfile } from "@fiscalbridge/financial-contracts";
import { defaultBankProfile, defaultLedgerProfile } from "@fiscalbridge/reconciliation-importers";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeAuditLogRepo, FakeImportRepo } from "../../test/fake-import-repos.js";
import { FixedClock, SequentialIdGenerator } from "../testing/index.js";
import {
  IMPORT_DEDUPLICATED,
  MAX_IMPORTS_PER_SESSION,
  importMovements,
  type ImportMovementsDeps,
  type ImportMovementsInput,
} from "./import-movements.js";
import { sessionActorHash } from "./session.js";

const NOW = "2026-12-01T08:00:00.000Z";
const SESSION = "s-session-000000000001";
const OTHER_SESSION = "s-session-000000000002";
const SCOPE = "DEMO-ACC-001";

const BANK_CSV = [
  "date,amount,reference,description",
  "2026-11-02,1500.00,INV-001,Customer payment DEMO Corp",
  "2026-11-03,-25.50,,Bank fee COMISION",
].join("\n");

const LEDGER_CSV = [
  "date,debit,credit,reference,description",
  "2026-11-02,1500.00,,INV-001,Customer payment DEMO Corp",
  "2026-11-04,,320.00,PO-77,Supplier DEMO Ltd",
  "2026-11-05,abc,,PO-78,Bad amount row",
].join("\n");

const encoder = new TextEncoder();
const bytesOf = (text: string): Uint8Array => encoder.encode(text);

const bankProfile = (): ImportProfile =>
  defaultBankProfile({ date: "date", amount: "amount", reference: "reference", description: "description" });
const ledgerProfile = (): ImportProfile =>
  defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description" });

let sessions: Set<string>;
let imports: FakeImportRepo;
let audit: FakeAuditLogRepo;
let deps: ImportMovementsDeps;

function setup(maxStoredMovements?: number): void {
  sessions = new Set([SESSION, OTHER_SESSION]);
  audit = new FakeAuditLogRepo(sessions);
  imports = new FakeImportRepo(sessions, maxStoredMovements, audit);
  deps = { imports, audit, clock: new FixedClock(NOW), ids: new SequentialIdGenerator("t") };
}

function bankInput(overrides: Partial<ImportMovementsInput> = {}): ImportMovementsInput {
  return { sessionId: SESSION, source: "bank", bytes: bytesOf(BANK_CSV), profile: bankProfile(), accountScopeId: SCOPE, ...overrides };
}

function auditOf(sessionId = SESSION): AuditRecord[] {
  return audit.records.get(sessionId) ?? [];
}

function lastAudit(sessionId = SESSION): AuditRecord {
  const record = auditOf(sessionId).at(-1);
  if (record === undefined) throw new Error("missing audit record");
  return record;
}

beforeEach(() => {
  setup();
});

describe("importMovements: happy path (Requirements 5.12, 5.19, 16.1)", () => {
  it("imports a bank CSV, stores one record and audits OK with the import ID", async () => {
    const result = await importMovements(deps, bankInput());
    if (!result.ok) throw new Error(`unexpected ${result.error}`);
    const { importId, importResult, created } = result.value;

    expect(created).toBe(true);
    expect(importResult.accountScopeId).toBe(SCOPE);
    expect(importResult.totalRows).toBe(2);
    expect(importResult.acceptedRows).toBe(2);
    expect(importResult.fileContentHash).toBe(sha256Hex(bytesOf(BANK_CSV)));
    expect(importResult.movements.map((movement) => movement.signedAmount.minorUnits)).toEqual([150000n, -2550n]);

    expect(await imports.count(SESSION)).toBe(1);
    expect((await imports.get(SESSION, importId))?.importResult).toEqual(importResult);
    expect(auditOf()).toHaveLength(1);
    expect(lastAudit()).toMatchObject({ action: "import_movements", entityIds: [importId], outcomeCode: "OK" });
  });

  it("imports a ledger CSV with Debit_Credit_Columns and keeps the row error traceable", async () => {
    const result = await importMovements(deps, {
      sessionId: SESSION,
      source: "ledger",
      bytes: bytesOf(LEDGER_CSV),
      profile: ledgerProfile(),
      accountScopeId: SCOPE,
    });
    if (!result.ok) throw new Error(`unexpected ${result.error}`);
    const { importResult } = result.value;
    expect(importResult.totalRows).toBe(3);
    expect(importResult.acceptedRows + importResult.rejectedRows).toBe(3);
    expect(importResult.rejectedRows).toBe(1);
    expect(importResult.rowErrors.map((rowError) => rowError.code)).toEqual(["AMOUNT_FORMAT_INVALID"]);
    expect(importResult.movements.map((movement) => movement.signedAmount.minorUnits)).toEqual([150000n, -32000n]);
    expect(lastAudit().outcomeCode).toBe("OK");
  });
});

describe("importMovements: re-import deduplication (Requirement 5.11, financial invariant 4)", () => {
  it("returns the existing Import_Result for the same content, source, profile and Account_Scope_ID", async () => {
    const first = await importMovements(deps, bankInput());
    // A cosmetic profile change (name only) keeps the fingerprint.
    const second = await importMovements(deps, bankInput({ profile: { ...bankProfile(), name: "Renamed" } }));
    if (!first.ok || !second.ok) throw new Error("import failed");

    expect(second.value.created).toBe(false);
    expect(second.value.importId).toBe(first.value.importId);
    expect(second.value.importResult).toEqual(first.value.importResult);
    expect(await imports.count(SESSION)).toBe(1);
    expect(auditOf().map((record) => record.outcomeCode)).toEqual(["OK", IMPORT_DEDUPLICATED]);
    expect(lastAudit().entityIds).toEqual([first.value.importId]);
  });

  it("stores one Import_Result when the same file is uploaded twice concurrently", async () => {
    const [a, b] = await Promise.all([importMovements(deps, bankInput()), importMovements(deps, bankInput())]);
    if (!a.ok || !b.ok) throw new Error("import failed");
    expect([a.value.created, b.value.created].sort()).toEqual([false, true]);
    expect(a.value.importId).toBe(b.value.importId);
    expect(await imports.count(SESSION)).toBe(1);
  });

  it("creates a distinct import with distinct Movement_IDs for a different profile", async () => {
    const first = await importMovements(deps, bankInput());
    const inverted = { ...bankProfile(), sign: { ...bankProfile().sign, invertSign: true } };
    const second = await importMovements(deps, bankInput({ profile: inverted }));
    if (!first.ok || !second.ok) throw new Error("import failed");

    expect(second.value.created).toBe(true);
    expect(second.value.importId).not.toBe(first.value.importId);
    const firstIds = first.value.importResult.movements.map((movement) => movement.movementId);
    const secondIds = second.value.importResult.movements.map((movement) => movement.movementId);
    expect(secondIds.filter((id) => firstIds.includes(id))).toEqual([]);
    expect(second.value.importResult.movements.map((movement) => movement.signedAmount.minorUnits)).toEqual([-150000n, 2550n]);
    expect(await imports.count(SESSION)).toBe(2);
  });

  it("creates a distinct import for a different Account_Scope_ID or another session", async () => {
    await importMovements(deps, bankInput());
    const otherScope = await importMovements(deps, bankInput({ accountScopeId: "DEMO-ACC-002" }));
    const otherSession = await importMovements(deps, bankInput({ sessionId: OTHER_SESSION }));
    expect(otherScope.ok && otherScope.value.created).toBe(true);
    expect(otherSession.ok && otherSession.value.created).toBe(true);
    expect(await imports.count(SESSION)).toBe(2);
    expect(await imports.count(OTHER_SESSION)).toBe(1);
  });
});

describe("importMovements: limits (Requirements 14.7, 14.9)", () => {
  it(`returns SESSION_LIMIT_EXCEEDED after ${String(MAX_IMPORTS_PER_SESSION)} imports, still replays an existing one`, async () => {
    for (let index = 0; index < MAX_IMPORTS_PER_SESSION; index += 1) {
      const csv = `${BANK_CSV}\n2026-11-10,${String(index + 1)}.00,REF-${String(index)},Row ${String(index)}`;
      const result = await importMovements(deps, bankInput({ bytes: bytesOf(csv) }));
      expect(result.ok).toBe(true);
    }
    const before = structuredClone(imports.records.get(SESSION));

    expect(await importMovements(deps, bankInput())).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
    expect(imports.records.get(SESSION)).toEqual(before);
    expect(lastAudit()).toMatchObject({ outcomeCode: "SESSION_LIMIT_EXCEEDED", entityIds: [] });

    const replayCsv = `${BANK_CSV}\n2026-11-10,1.00,REF-0,Row 0`;
    const replay = await importMovements(deps, bankInput({ bytes: bytesOf(replayCsv) }));
    expect(replay.ok && replay.value.created).toBe(false);
  });

  it("honours a configured per-session limit", async () => {
    expect((await importMovements(deps, bankInput(), { maxImportsPerSession: 1 })).ok).toBe(true);
    const second = await importMovements(deps, bankInput({ accountScopeId: "DEMO-ACC-002" }), { maxImportsPerSession: 1 });
    expect(second).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
  });

  it("passes CAPACITY_EXCEEDED through, audits it and stores nothing", async () => {
    setup(1);
    expect(await importMovements(deps, bankInput())).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
    expect(await imports.count(SESSION)).toBe(0);
    expect(lastAudit()).toMatchObject({ outcomeCode: "CAPACITY_EXCEEDED", entityIds: [] });
  });
});

describe("importMovements: errors and audit (Requirements 3.6, 16.1, 16.2)", () => {
  it.each([
    ["INVALID_ENCODING", Uint8Array.from([0x64, 0x61, 0xff, 0xfe, 0x0a])],
    ["EMPTY_FILE", bytesOf("date,amount,reference,description\n")],
    ["CSV_MALFORMED", bytesOf('date,amount,reference,description\n2026-11-02,1.00,"open,x')],
  ])("audits the file-level error %s and stores nothing", async (code, bytes) => {
    expect(await importMovements(deps, bankInput({ bytes }))).toEqual({ ok: false, error: code });
    expect(await imports.count(SESSION)).toBe(0);
    expect(lastAudit()).toMatchObject({ action: "import_movements", outcomeCode: code, entityIds: [] });
  });

  it("rejects an oversized file before hashing or parsing", async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024 + 1);
    expect(await importMovements(deps, bankInput({ bytes }))).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
    expect(lastAudit().outcomeCode).toBe("FILE_TOO_LARGE");
  });

  it("validates source, profile, profile source and Account_Scope_ID at the boundary", async () => {
    expect(await importMovements(deps, bankInput({ source: "erp" }))).toEqual({ ok: false, error: "SOURCE_INVALID" });
    expect(await importMovements(deps, bankInput({ profile: { name: "x" } }))).toEqual({ ok: false, error: "IMPORT_PROFILE_INVALID" });
    expect(await importMovements(deps, bankInput({ profile: { ...bankProfile(), contractVersion: 2 } }))).toEqual({
      ok: false,
      error: "UNSUPPORTED_CONTRACT_VERSION",
    });
    expect(await importMovements(deps, bankInput({ source: "ledger" }))).toEqual({ ok: false, error: "PROFILE_SOURCE_MISMATCH" });
    expect(await importMovements(deps, bankInput({ accountScopeId: "" }))).toEqual({ ok: false, error: "ACCOUNT_SCOPE_ID_INVALID" });
    expect(auditOf().map((record) => record.outcomeCode)).toEqual([
      "SOURCE_INVALID",
      "IMPORT_PROFILE_INVALID",
      "UNSUPPORTED_CONTRACT_VERSION",
      "PROFILE_SOURCE_MISMATCH",
      "ACCOUNT_SCOPE_ID_INVALID",
    ]);
    expect(await imports.count(SESSION)).toBe(0);
  });

  it("returns SESSION_ID_INVALID for a malformed session ID without auditing", async () => {
    expect(await importMovements(deps, bankInput({ sessionId: "bad id" }))).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(audit.records.size).toBe(0);
  });

  it("returns SESSION_NOT_FOUND for an unknown session, for valid and invalid files alike", async () => {
    const unknown = "s-session-999999999999";
    expect(await importMovements(deps, bankInput({ sessionId: unknown }))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
    expect(await importMovements(deps, bankInput({ sessionId: unknown, bytes: bytesOf("") }))).toEqual({
      ok: false,
      error: "SESSION_NOT_FOUND",
    });
    expect(audit.records.size).toBe(0);
    expect(imports.records.size).toBe(0);
  });

  it("writes audit records with only the Requirement 16.1 fields and no session ID or file content", async () => {
    const result = await importMovements(deps, bankInput());
    if (!result.ok) throw new Error("import failed");
    const record = lastAudit();
    expect(Object.keys(record).sort()).toEqual(["action", "actor", "entityIds", "outcomeCode", "recordId", "timestamp"]);
    expect(validate(AuditRecordSchema, record).ok).toBe(true);
    expect(record.actor).toBe(sessionActorHash(SESSION));
    expect(record.timestamp).toBe(NOW);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(SESSION);
    expect(serialized).not.toContain("INV-001");
    expect(serialized).not.toContain("Customer payment");
  });
});
