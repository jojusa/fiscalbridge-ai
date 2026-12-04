/**
 * Shared adapter contract suite for the persistence Ports of
 * `@fiscalbridge/reconciliation-application` (Requirements 14.2, 15.2, 15.3,
 * 16.3; reused by the P1 PostgreSQL_Adapter, Requirement 20.1).
 *
 * The suite tests only behaviour that the Port TSDoc promises (`ports.ts`), never
 * adapter internals: every adapter that implements `PersistencePorts` must pass
 * it unchanged. Register it from a test file of the adapter:
 *
 * ```ts
 * definePersistenceContractSuite("In_Memory_Adapter", async ({ limits }) => ({
 *   ports: createInMemoryAdapter(limits === undefined ? {} : { limits }),
 * }));
 * ```
 *
 * The factory must return a fresh, empty adapter on every call. `cleanup`, when
 * given, runs after each test (for example to drop a database schema).
 * Capacity tests call the factory with small Capacity_Limits; an adapter that
 * cannot be configured with limits sets `supportsCapacityLimits: false` and those
 * tests are skipped. The stored-bytes limit is adapter-specific (its size measure
 * is not part of the Port) and is covered by the adapter's own tests.
 */
import type { AuditRecord, ImportRecord, ManualDecision, Movement, ReconciliationRun } from "@fiscalbridge/financial-contracts";
import type { PersistencePorts, RunChange, RunCreation } from "@fiscalbridge/reconciliation-application";
import { afterEach, describe, expect, it } from "vitest";
import type { CapacityLimits } from "../../src/index.js";
import {
  auditRecord,
  createRunIdempotency,
  decision,
  decisionIdempotency,
  explanationRecord,
  importRecord,
  importResult,
  movement,
  reconciliationResult,
  run,
  sessionIdOf,
  sessionRecord,
  uuidOf,
} from "../fixtures.js";

export interface ContractAdapterOptions {
  /** Capacity_Limits overrides for this adapter instance; unset means the defaults. */
  readonly limits?: Partial<CapacityLimits>;
}

export interface ContractAdapterHandle {
  readonly ports: PersistencePorts;
  /** Releases resources after each test. */
  readonly cleanup?: () => Promise<void>;
}

export type ContractAdapterFactory = (options: ContractAdapterOptions) => Promise<ContractAdapterHandle>;

export interface ContractSuiteOptions {
  /** False when the factory cannot apply `limits`; capacity tests are then skipped. Default true. */
  readonly supportsCapacityLimits?: boolean;
}

const S1 = sessionIdOf(1);
const S2 = sessionIdOf(2);
const IMPORT_POLICY = { maxImportsPerSession: 20 } as const;
const RUN_POLICY = 20;
const AI_QUOTA = 20;
/** Above 2^53 and below the 10^19 Amount_Text_Limits bound. */
const HUGE = 2n ** 63n + 12_345n;

// ---------------------------------------------------------------- record builders

function runCreation(runId: string, key: string, overrides: Partial<RunCreation> = {}): RunCreation {
  return {
    run: run(runId),
    idempotency: createRunIdempotency(runId, key),
    auditRecords: [auditRecord(`audit-${runId}`)],
    maxRunsPerSession: RUN_POLICY,
    ...overrides,
  };
}

/** A valid change of `base` from `expectedRunVersion` to the next version. */
function approveChange(runId: string, expectedRunVersion: number, key: string, base: ReconciliationRun = run(runId)): RunChange {
  return {
    runId,
    expectedRunVersion,
    nextRun: { ...base, runVersion: expectedRunVersion + 1, result: reconciliationResult("Manually_Reconciled") },
    decisions: [decision(key, expectedRunVersion)],
    auditRecords: [auditRecord(`audit-${key}`, "approve_match")],
    idempotency: decisionIdempotency(runId, key, expectedRunVersion + 1),
  };
}

function hugeImport(source: "bank" | "ledger", minorUnits: bigint) {
  const base = importResult(source, 1, `huge-${source}`);
  const moved: Movement = movement(source, 1, minorUnits);
  return { ...base, movements: [moved] };
}

/** Mutates a field of a value the caller holds, bypassing readonly typing. */
function setField(target: unknown, key: string, value: unknown): void {
  (target as Record<string, unknown>)[key] = value;
}

/** Empties an array the caller holds, bypassing readonly typing. */
function clearArray(target: unknown): void {
  (target as unknown[]).length = 0;
}

/** Function-valued property names of an object and its prototypes (constructor excluded). */
function methodNames(target: object): string[] {
  const names = new Set<string>();
  let proto: unknown = target;
  while (proto !== null && proto !== Object.prototype && typeof proto === "object") {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name !== "constructor" && typeof (target as Record<string, unknown>)[name] === "function") names.add(name);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return [...names].sort();
}

// ---------------------------------------------------------------- observation

const IMPORT_IDS = ["import-1", "import-2", "import-3"];
const RUN_IDS = ["run-1", "run-2"];
const KEYS = [1, 2, 3, 4, 5, 6, 7, 8].map(uuidOf);

/**
 * Everything a Port reader can observe about one session (without mutating it),
 * used to prove that a refused write or another session's activity changed nothing.
 */
async function observe(ports: PersistencePorts, sessionId: string) {
  const imports: (ImportRecord | undefined)[] = [];
  for (const importId of IMPORT_IDS) imports.push(await ports.imports.get(sessionId, importId));
  const decisions: (readonly ManualDecision[])[] = [];
  const decisionKeys: unknown[] = [];
  for (const runId of RUN_IDS) {
    decisions.push(await ports.decisions.list(sessionId, runId));
    for (const key of KEYS) decisionKeys.push(await ports.idempotency.get(sessionId, { operation: "manual_decision", runId }, key));
  }
  const createKeys: unknown[] = [];
  for (const key of KEYS) createKeys.push(await ports.idempotency.get(sessionId, { operation: "create_run" }, key));
  return {
    session: await ports.sessions.get(sessionId),
    importCount: await ports.imports.count(sessionId),
    imports,
    runCount: await ports.runs.count(sessionId),
    runs: await ports.runs.list(sessionId),
    decisions,
    createKeys,
    decisionKeys,
    explanation: await ports.explanations.get(sessionId, explanationRecord("e1").key),
    audit: await ports.audit.list(sessionId),
  };
}

// ---------------------------------------------------------------- suite

export function definePersistenceContractSuite(
  name: string,
  factory: ContractAdapterFactory,
  suiteOptions: ContractSuiteOptions = {},
): void {
  const supportsCapacityLimits = suiteOptions.supportsCapacityLimits ?? true;

  describe(`persistence contract: ${name}`, () => {
    const cleanups: (() => Promise<void>)[] = [];

    afterEach(async () => {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    });

    async function open(options: ContractAdapterOptions = {}): Promise<PersistencePorts> {
      const handle = await factory(options);
      if (handle.cleanup !== undefined) cleanups.push(handle.cleanup);
      return handle.ports;
    }

    async function withSession(ports: PersistencePorts, sessionId: string, lastActivityAt?: string): Promise<void> {
      expect((await ports.sessions.create(sessionRecord(sessionId, lastActivityAt))).ok).toBe(true);
    }

    /** Fills every repository of the session with one known record set. */
    async function populate(ports: PersistencePorts, sessionId: string): Promise<void> {
      await withSession(ports, sessionId);
      expect((await ports.imports.insert(sessionId, importRecord("import-1", importResult("bank", 2)), IMPORT_POLICY)).ok).toBe(true);
      expect(await ports.runs.create(sessionId, runCreation("run-1", uuidOf(1)))).toEqual({ ok: true, value: undefined });
      expect(await ports.runs.commitChange(sessionId, approveChange("run-1", 0, uuidOf(2)))).toEqual({ ok: true, value: undefined });
      expect(await ports.explanations.put(sessionId, explanationRecord("e1"))).toEqual({ ok: true, value: undefined });
      expect((await ports.explanations.reserveProviderCall(sessionId, AI_QUOTA)).ok).toBe(true);
      expect(await ports.audit.append(sessionId, auditRecord("audit-export", "export_run"))).toEqual({ ok: true, value: undefined });
    }

    // ------------------------------------------------------------ sessions

    describe("SessionRepo", () => {
      it("creates, reads and touches a session and refuses a duplicate ID", async () => {
        const ports = await open();
        expect(await ports.sessions.create(sessionRecord(S1))).toEqual({ ok: true, value: sessionRecord(S1) });
        expect(await ports.sessions.create(sessionRecord(S1, "2026-01-05T00:00:00.000Z"))).toEqual({ ok: false, error: "SESSION_EXISTS" });
        expect(await ports.sessions.get(S1)).toEqual(sessionRecord(S1));
        expect(await ports.sessions.get(S2)).toBeUndefined();

        const at = "2026-01-02T00:00:00.000Z";
        expect(await ports.sessions.touch(S1, at)).toEqual({ ok: true, value: sessionRecord(S1, at) });
        expect(await ports.sessions.get(S1)).toEqual(sessionRecord(S1, at));
        expect(await ports.sessions.touch(S2, at)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.sessions.get(S2)).toBeUndefined();
      });

      it("lists sessions inactive at or before a cutoff, ordered by last activity then ID", async () => {
        const ports = await open();
        await withSession(ports, sessionIdOf(4), "2026-01-01T00:00:02.000Z");
        await withSession(ports, sessionIdOf(3), "2026-01-01T00:00:01.000Z");
        await withSession(ports, sessionIdOf(2), "2026-01-01T00:00:00.000Z");
        await withSession(ports, sessionIdOf(1), "2026-01-01T00:00:01.000Z");
        expect(await ports.sessions.listInactiveSince("2026-01-01T00:00:01.000Z")).toEqual([
          sessionIdOf(2),
          sessionIdOf(1),
          sessionIdOf(3),
        ]);
        await ports.sessions.touch(sessionIdOf(2), "2026-01-03T00:00:00.000Z");
        expect(await ports.sessions.listInactiveSince("2026-01-01T00:00:01.000Z")).toEqual([sessionIdOf(1), sessionIdOf(3)]);
        expect(await ports.sessions.listInactiveSince("2025-12-31T23:59:59.000Z")).toEqual([]);
      });
    });

    // ------------------------------------------------------------ imports

    describe("ImportResultRepo", () => {
      it("stores an import and reads it back by ID and by dedupe key", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const record = importRecord("import-1", importResult("bank", 2));
        expect(await ports.imports.insert(S1, record, IMPORT_POLICY)).toEqual({ ok: true, value: { record, created: true } });
        expect(await ports.imports.get(S1, "import-1")).toEqual(record);
        expect(await ports.imports.get(S1, "import-9")).toBeUndefined();
        expect(await ports.imports.count(S1)).toBe(1);
        const key = {
          source: "bank" as const,
          fileContentHash: record.importResult.fileContentHash,
          profileFingerprint: record.profileFingerprint,
          accountScopeId: record.importResult.accountScopeId,
        };
        expect(await ports.imports.findByDedupeKey(S1, key)).toEqual(record);
        expect(await ports.imports.findByDedupeKey(S1, { ...key, source: "ledger" })).toBeUndefined();
      });

      it("returns the existing Import_Result for the same dedupe key and writes nothing (Requirement 5.11)", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const first = importRecord("import-1", importResult("bank", 2));
        await ports.imports.insert(S1, first, IMPORT_POLICY);
        const before = await observe(ports, S1);

        const again = { ...importRecord("import-2", importResult("bank", 2)), createdAt: "2026-01-01T00:05:00.000Z" };
        expect(await ports.imports.insert(S1, again, IMPORT_POLICY)).toEqual({ ok: true, value: { record: first, created: false } });
        // The dedupe check precedes the session limit: a re-import at the limit still replays.
        expect(await ports.imports.insert(S1, again, { maxImportsPerSession: 1 })).toEqual({
          ok: true,
          value: { record: first, created: false },
        });
        expect(await observe(ports, S1)).toEqual(before);

        // Any differing dedupe field is a different import.
        const otherProfile = importRecord("import-2", importResult("bank", 2), "other-profile");
        expect((await ports.imports.insert(S1, otherProfile, IMPORT_POLICY)).ok).toBe(true);
        const otherFile = importRecord("import-3", importResult("bank", 2, "other-file"));
        expect((await ports.imports.insert(S1, otherFile, IMPORT_POLICY)).ok).toBe(true);
        expect(await ports.imports.count(S1)).toBe(3);
      });

      it("checks session, import ID and session limit in order, writing nothing on error", async () => {
        const ports = await open();
        const record = importRecord("import-1", importResult("bank", 1));
        expect(await ports.imports.insert(S1, record, IMPORT_POLICY)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        await withSession(ports, S1);
        expect((await ports.imports.insert(S1, record, IMPORT_POLICY)).ok).toBe(true);
        const before = await observe(ports, S1);

        const sameId = importRecord("import-1", importResult("ledger", 1));
        expect(await ports.imports.insert(S1, sameId, { maxImportsPerSession: 1 })).toEqual({ ok: false, error: "IMPORT_ID_EXISTS" });
        const next = importRecord("import-2", importResult("ledger", 1));
        expect(await ports.imports.insert(S1, next, { maxImportsPerSession: 1 })).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
        expect(await observe(ports, S1)).toEqual(before);
      });

      it("never exceeds the session import limit under concurrent inserts", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const outcomes = await Promise.all(
          IMPORT_IDS.map((importId) =>
            ports.imports.insert(S1, importRecord(importId, importResult("bank", 1, importId)), { maxImportsPerSession: 2 }),
          ),
        );
        expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(2);
        expect(outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.error)).toEqual(["SESSION_LIMIT_EXCEEDED"]);
        expect(await ports.imports.count(S1)).toBe(2);
      });
    });

    // ------------------------------------------------------------ run creation

    describe("RunRepo.create", () => {
      it("stores the run, its idempotency record and its audit records together", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const creation = runCreation("run-1", uuidOf(1));
        expect(await ports.runs.create(S1, creation)).toEqual({ ok: true, value: undefined });
        expect(await ports.runs.get(S1, "run-1")).toEqual(creation.run);
        expect(await ports.runs.list(S1)).toEqual([creation.run]);
        expect(await ports.runs.count(S1)).toBe(1);
        expect(await ports.decisions.list(S1, "run-1")).toEqual([]);
        expect(await ports.idempotency.get(S1, { operation: "create_run" }, uuidOf(1))).toEqual(creation.idempotency);
        expect(await ports.audit.list(S1)).toEqual(creation.auditRecords);
      });

      it("checks preconditions in the documented order and writes nothing on error", async () => {
        const ports = await open();
        const base = runCreation("run-1", uuidOf(1));
        // RUN_CHANGE_INVALID precedes every stored-state check.
        expect(await ports.runs.create(S1, { ...base, run: run("run-1", 1, 1) })).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });
        expect(await ports.runs.create(S1, { ...base, idempotency: decisionIdempotency("run-1", uuidOf(1), 0) })).toEqual({
          ok: false,
          error: "RUN_CHANGE_INVALID",
        });
        expect(await ports.runs.create(S1, { ...base, idempotency: createRunIdempotency("run-2", uuidOf(1)) })).toEqual({
          ok: false,
          error: "RUN_CHANGE_INVALID",
        });
        expect(await ports.runs.create(S1, base)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });

        await withSession(ports, S1);
        expect((await ports.runs.create(S1, base)).ok).toBe(true);
        const before = await observe(ports, S1);
        // Reused key wins over a reused run ID and the session limit.
        expect(
          await ports.runs.create(S1, { ...runCreation("run-1", uuidOf(1)), maxRunsPerSession: 1 }),
        ).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_REUSED" });
        expect(await ports.runs.create(S1, { ...runCreation("run-1", uuidOf(3)), maxRunsPerSession: 1 })).toEqual({
          ok: false,
          error: "RUN_ID_EXISTS",
        });
        expect(await ports.runs.create(S1, { ...runCreation("run-2", uuidOf(3)), maxRunsPerSession: 1 })).toEqual({
          ok: false,
          error: "SESSION_LIMIT_EXCEEDED",
        });
        expect(await observe(ports, S1)).toEqual(before);
      });

      it("lets exactly one of concurrent creations with the same Idempotency_Key win", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const outcomes = await Promise.all(["run-1", "run-2"].map((runId) => ports.runs.create(S1, runCreation(runId, uuidOf(1)))));
        expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
        expect(outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.error)).toEqual(["IDEMPOTENCY_KEY_REUSED"]);
        expect(await ports.runs.count(S1)).toBe(1);
        const stored = await ports.idempotency.get(S1, { operation: "create_run" }, uuidOf(1));
        expect((await ports.runs.list(S1)).map((r) => r.runId)).toEqual([stored?.outcome.runId]);
      });

      it("lists runs by creation time, then Run ID", async () => {
        const ports = await open();
        await withSession(ports, S1);
        await ports.runs.create(S1, runCreation("run-a", uuidOf(1), { run: run("run-a", 1, 0, "2026-01-02T00:00:00.000Z") }));
        await ports.runs.create(S1, runCreation("run-c", uuidOf(2)));
        await ports.runs.create(S1, runCreation("run-b", uuidOf(3)));
        expect((await ports.runs.list(S1)).map((r) => r.runId)).toEqual(["run-b", "run-c", "run-a"]);
      });
    });

    // ------------------------------------------------------------ atomic version-checked writes

    describe("RunRepo.commitChange (Requirements 8.11, 8.14, 15.3)", () => {
      async function prepared(): Promise<PersistencePorts> {
        const ports = await open();
        await withSession(ports, S1);
        await withSession(ports, S2);
        expect((await ports.runs.create(S1, runCreation("run-1", uuidOf(1)))).ok).toBe(true);
        return ports;
      }

      it("stores run, decisions, audit and idempotency records together and increments Run_Version by 1", async () => {
        const ports = await prepared();
        const first = approveChange("run-1", 0, uuidOf(2));
        expect(await ports.runs.commitChange(S1, first)).toEqual({ ok: true, value: undefined });
        expect(await ports.runs.get(S1, "run-1")).toEqual(first.nextRun);
        expect(await ports.decisions.list(S1, "run-1")).toEqual(first.decisions);
        expect(await ports.idempotency.get(S1, { operation: "manual_decision", runId: "run-1" }, uuidOf(2))).toEqual(first.idempotency);
        expect(await ports.audit.list(S1)).toEqual([auditRecord("audit-run-1"), ...first.auditRecords]);

        const second = approveChange("run-1", 1, uuidOf(3));
        expect(await ports.runs.commitChange(S1, second)).toEqual({ ok: true, value: undefined });
        expect((await ports.runs.get(S1, "run-1"))?.runVersion).toBe(2);
        expect(await ports.decisions.list(S1, "run-1")).toEqual([...first.decisions, ...second.decisions]);
        expect(await ports.audit.list(S1)).toEqual([auditRecord("audit-run-1"), ...first.auditRecords, ...second.auditRecords]);
      });

      it("refuses a stale expected Run_Version with VERSION_CONFLICT and no partial writes", async () => {
        const ports = await prepared();
        expect((await ports.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(2)))).ok).toBe(true);
        const before = await observe(ports, S1);
        expect(await ports.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(3)))).toEqual({ ok: false, error: "VERSION_CONFLICT" });
        expect(await ports.runs.commitChange(S1, approveChange("run-1", 5, uuidOf(4)))).toEqual({ ok: false, error: "VERSION_CONFLICT" });
        // The version check precedes the key check.
        expect(await ports.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(2)))).toEqual({ ok: false, error: "VERSION_CONFLICT" });
        expect(await observe(ports, S1)).toEqual(before);
      });

      it("refuses a reused Idempotency_Key with IDEMPOTENCY_KEY_REUSED and no partial writes", async () => {
        const ports = await prepared();
        expect((await ports.runs.commitChange(S1, approveChange("run-1", 0, uuidOf(2)))).ok).toBe(true);
        const before = await observe(ports, S1);
        expect(await ports.runs.commitChange(S1, approveChange("run-1", 1, uuidOf(2)))).toEqual({
          ok: false,
          error: "IDEMPOTENCY_KEY_REUSED",
        });
        expect(await observe(ports, S1)).toEqual(before);
      });

      it("refuses a malformed change with RUN_CHANGE_INVALID and no partial writes", async () => {
        const ports = await prepared();
        const before = await observe(ports, S1);
        const change = approveChange("run-1", 0, uuidOf(2));
        const invalid: RunChange[] = [
          { ...change, nextRun: { ...change.nextRun, runVersion: 2 } },
          { ...change, nextRun: { ...change.nextRun, runId: "run-2" } },
          { ...change, decisions: [decision(uuidOf(2), 1)] },
          { ...change, idempotency: createRunIdempotency("run-1", uuidOf(2)) },
          { ...change, idempotency: decisionIdempotency("run-2", uuidOf(2), 1) },
          { ...change, idempotency: decisionIdempotency("run-1", uuidOf(2), 2) },
          { ...change, nextRun: { ...change.nextRun, bankImport: importResult("bank", 2) } },
          { ...change, nextRun: { ...change.nextRun, createdAt: "2026-01-09T00:00:00.000Z" } },
        ];
        for (const candidate of invalid) {
          expect(await ports.runs.commitChange(S1, candidate)).toEqual({ ok: false, error: "RUN_CHANGE_INVALID" });
        }
        expect(await observe(ports, S1)).toEqual(before);
      });

      it("reports another session's run exactly like a missing run (Requirement 14.3)", async () => {
        const ports = await prepared();
        const change = approveChange("run-1", 0, uuidOf(2));
        expect(await ports.runs.commitChange(S2, change)).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
        expect(await ports.runs.commitChange(S1, approveChange("run-2", 0, uuidOf(2)))).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
        expect(await ports.runs.commitChange(sessionIdOf(9), change)).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
        expect((await ports.runs.get(S1, "run-1"))?.runVersion).toBe(0);
        expect(await ports.runs.get(S2, "run-1")).toBeUndefined();
      });

      it("lets exactly one of concurrent changes with the same expected Run_Version win", async () => {
        const ports = await prepared();
        const changes = [2, 3, 4, 5, 6, 7].map((n) => approveChange("run-1", 0, uuidOf(n)));
        const outcomes = await Promise.all(changes.map((change) => ports.runs.commitChange(S1, change)));
        expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
        expect(outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.error)).toEqual(
          Array.from({ length: changes.length - 1 }, () => "VERSION_CONFLICT"),
        );
        const winner = changes[outcomes.findIndex((outcome) => outcome.ok)];
        expect((await ports.runs.get(S1, "run-1"))?.runVersion).toBe(1);
        expect(await ports.decisions.list(S1, "run-1")).toEqual(winner?.decisions);
        expect(await ports.audit.list(S1)).toEqual([auditRecord("audit-run-1"), ...(winner?.auditRecords ?? [])]);
        for (const change of changes) {
          const stored = await ports.idempotency.get(S1, change.idempotency.scope, change.idempotency.idempotencyKey);
          expect(stored).toEqual(change === winner ? change.idempotency : undefined);
        }
      });
    });

    // ------------------------------------------------------------ Explanations

    describe("ExplanationRepo", () => {
      it("caches by session and full cache key, replacing an entry with the same key", async () => {
        const ports = await open();
        await withSession(ports, S1);
        await withSession(ports, S2);
        const record = explanationRecord("e1");
        expect(await ports.explanations.put(S1, record)).toEqual({ ok: true, value: undefined });
        expect(await ports.explanations.get(S1, record.key)).toEqual(record);
        expect(await ports.explanations.get(S2, record.key)).toBeUndefined();
        for (const field of ["provider", "model", "promptVersion"] as const) {
          expect(await ports.explanations.get(S1, { ...record.key, [field]: "other" })).toBeUndefined();
        }
        expect(await ports.explanations.get(S1, explanationRecord("e2").key)).toBeUndefined();

        const otherModel = { ...explanationRecord("e1", "Other model"), key: { ...record.key, model: "other" } };
        await ports.explanations.put(S1, otherModel);
        const replaced = explanationRecord("e1", "Replaced summary");
        await ports.explanations.put(S1, replaced);
        expect(await ports.explanations.get(S1, record.key)).toEqual(replaced);
        expect(await ports.explanations.get(S1, otherModel.key)).toEqual(otherModel);
        expect(await ports.explanations.put(sessionIdOf(9), record)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
      });

      it("counts provider calls per session up to the quota (Requirement 10.11)", async () => {
        const ports = await open();
        await withSession(ports, S1);
        await withSession(ports, S2);
        expect(await ports.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: true, value: { callsUsed: 1 } });
        expect(await ports.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: true, value: { callsUsed: 2 } });
        expect(await ports.explanations.reserveProviderCall(S1, 2)).toEqual({ ok: false, error: "AI_QUOTA_EXCEEDED" });
        // A refused reservation does not count: a larger quota continues from 2.
        expect(await ports.explanations.reserveProviderCall(S1, 3)).toEqual({ ok: true, value: { callsUsed: 3 } });
        expect(await ports.explanations.reserveProviderCall(S2, 2)).toEqual({ ok: true, value: { callsUsed: 1 } });
        expect(await ports.explanations.reserveProviderCall(sessionIdOf(9), 2)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
      });

      it("never exceeds the quota under concurrent reservations", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const outcomes = await Promise.all(Array.from({ length: AI_QUOTA + 5 }, () => ports.explanations.reserveProviderCall(S1, AI_QUOTA)));
        const used = outcomes.flatMap((outcome) => (outcome.ok ? [outcome.value.callsUsed] : []));
        expect(used.sort((a, b) => a - b)).toEqual(Array.from({ length: AI_QUOTA }, (_, index) => index + 1));
        expect(outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.error)).toEqual(
          Array.from({ length: 5 }, () => "AI_QUOTA_EXCEEDED"),
        );
      });
    });

    // ------------------------------------------------------------ Audit_Log

    describe("AuditLogRepo (Requirement 16.3)", () => {
      it("appends in order for an existing session only", async () => {
        const ports = await open();
        expect(await ports.audit.append(S1, auditRecord("a1"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.audit.list(S1)).toEqual([]);
        await withSession(ports, S1);
        const records = [auditRecord("a1"), auditRecord("a2", "export_run"), auditRecord("a3", "approve_match", "VERSION_CONFLICT")];
        for (const record of records) expect(await ports.audit.append(S1, record)).toEqual({ ok: true, value: undefined });
        expect(await ports.audit.list(S1)).toEqual(records);
      });

      it("exposes no update or delete operation on the Audit_Log or the write-once stores", async () => {
        const ports = await open();
        // `canAppend` only answers whether records would fit; it writes nothing.
        expect(methodNames(ports.audit)).toEqual(["append", "canAppend", "list"]);
        expect(methodNames(ports.decisions)).toEqual(["list"]);
        expect(methodNames(ports.idempotency)).toEqual(["get"]);
      });

      it("refuses a record beyond the per-session limit and keeps every earlier record unchanged (Requirement 16.4)", async () => {
        const ports = await open({ limits: { maxAuditRecordsPerSession: 2 } });
        await withSession(ports, S1);
        const first = auditRecord("limit-1", "export_run");
        const second = auditRecord("limit-2", "export_run");
        expect((await ports.audit.append(S1, first)).ok).toBe(true);
        expect((await ports.audit.append(S1, second)).ok).toBe(true);
        expect(await ports.audit.canAppend(S1, 1)).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
        expect(await ports.audit.append(S1, auditRecord("limit-3", "export_run"))).toEqual({ ok: false, error: "SESSION_LIMIT_EXCEEDED" });
        expect(await ports.audit.list(S1)).toEqual([first, second]);
      });
    });

    // ------------------------------------------------------------ session isolation

    describe("session isolation (Requirement 14.2)", () => {
      it("never returns one session's data to another session", async () => {
        const ports = await open();
        await populate(ports, S1);
        await withSession(ports, S2);
        const empty = {
          session: sessionRecord(S2),
          importCount: 0,
          imports: IMPORT_IDS.map(() => undefined),
          runCount: 0,
          runs: [],
          decisions: RUN_IDS.map(() => []),
          createKeys: KEYS.map(() => undefined),
          decisionKeys: RUN_IDS.flatMap(() => KEYS.map(() => undefined)),
          explanation: undefined,
          audit: [],
        };
        expect(await observe(ports, S2)).toEqual(empty);
        const record = importRecord("import-1", importResult("bank", 2));
        expect(
          await ports.imports.findByDedupeKey(S2, {
            source: "bank",
            fileContentHash: record.importResult.fileContentHash,
            profileFingerprint: record.profileFingerprint,
            accountScopeId: record.importResult.accountScopeId,
          }),
        ).toBeUndefined();
        // Reads for a session that was never created are empty, not errors.
        expect((await observe(ports, sessionIdOf(9))).importCount).toBe(0);
        expect(await ports.runs.list(sessionIdOf(9))).toEqual([]);
      });

      it("keeps equal IDs, keys and dedupe keys of different sessions independent", async () => {
        const ports = await open();
        await populate(ports, S1);
        await populate(ports, S2);
        expect(await observe(ports, S2)).toEqual({ ...(await observe(ports, S1)), session: sessionRecord(S2) });

        const s2Before = await observe(ports, S2);
        expect((await ports.runs.commitChange(S1, approveChange("run-1", 1, uuidOf(3)))).ok).toBe(true);
        expect((await ports.imports.insert(S1, importRecord("import-2", importResult("ledger", 1)), IMPORT_POLICY)).ok).toBe(true);
        await ports.explanations.put(S1, explanationRecord("e1", "Changed in S1"));
        await ports.audit.append(S1, auditRecord("audit-s1-only"));
        await ports.sessions.touch(S1, "2026-01-02T00:00:00.000Z");
        expect(await observe(ports, S2)).toEqual(s2Before);
        // Provider call counters are per session: both made one call in populate().
        expect(await ports.explanations.reserveProviderCall(S2, AI_QUOTA)).toEqual({ ok: true, value: { callsUsed: 2 } });
      });
    });

    // ------------------------------------------------------------ session erasure

    describe("SessionRepo.deleteSessionData (Requirements 14.5, 14.6, 16.3)", () => {
      const deletion = auditRecord("audit-delete", "delete_session_data");

      it("erases every record of the session in every repository, then keeps only the deletion record", async () => {
        const ports = await open();
        await populate(ports, S1);
        await populate(ports, S2);
        const otherBefore = await observe(ports, S2);

        expect(await ports.sessions.deleteSessionData(S1, { auditRecord: deletion })).toEqual({ ok: true, value: undefined });
        expect(await observe(ports, S1)).toEqual({
          session: undefined,
          importCount: 0,
          imports: IMPORT_IDS.map(() => undefined),
          runCount: 0,
          runs: [],
          decisions: RUN_IDS.map(() => []),
          createKeys: KEYS.map(() => undefined),
          decisionKeys: RUN_IDS.flatMap(() => KEYS.map(() => undefined)),
          explanation: undefined,
          audit: [deletion],
        });
        expect(await ports.sessions.listInactiveSince("2030-01-01T00:00:00.000Z")).toEqual([S2]);
        expect(await observe(ports, S2)).toEqual(otherBefore);
      });

      it("refuses writes to the erased session", async () => {
        const ports = await open();
        await populate(ports, S1);
        await ports.sessions.deleteSessionData(S1, { auditRecord: deletion });

        expect(await ports.sessions.touch(S1, "2026-01-02T00:00:00.000Z")).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.audit.append(S1, auditRecord("late"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.imports.insert(S1, importRecord("import-2", importResult("ledger", 1)), IMPORT_POLICY)).toEqual({
          ok: false,
          error: "SESSION_NOT_FOUND",
        });
        expect(await ports.runs.create(S1, runCreation("run-2", uuidOf(5)))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.runs.commitChange(S1, approveChange("run-1", 1, uuidOf(5)))).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
        expect(await ports.explanations.put(S1, explanationRecord("e2"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.explanations.reserveProviderCall(S1, AI_QUOTA)).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
        expect(await ports.audit.list(S1)).toEqual([deletion]);
      });

      it("starts a re-created session from empty, including the AI call counter and dedupe keys", async () => {
        const ports = await open();
        await populate(ports, S1);
        await ports.sessions.deleteSessionData(S1, { auditRecord: deletion });
        await withSession(ports, S1);
        expect(await ports.explanations.reserveProviderCall(S1, AI_QUOTA)).toEqual({ ok: true, value: { callsUsed: 1 } });
        const record = importRecord("import-1", importResult("bank", 2));
        expect(await ports.imports.insert(S1, record, IMPORT_POLICY)).toEqual({ ok: true, value: { record, created: true } });
        expect((await ports.runs.create(S1, runCreation("run-1", uuidOf(1)))).ok).toBe(true);
      });

      it("refuses a retention sweep of a session active after the cutoff and changes nothing", async () => {
        const ports = await open();
        await populate(ports, S1);
        await populate(ports, S2);
        await ports.sessions.touch(S1, "2026-01-03T00:00:00.000Z");
        const before = await observe(ports, S1);
        const expiry = { auditRecord: auditRecord("audit-expire", "expire_session"), onlyIfInactiveSince: "2026-01-02T00:00:00.000Z" };
        expect(await ports.sessions.deleteSessionData(S1, expiry)).toEqual({ ok: false, error: "SESSION_ACTIVE" });
        expect(await observe(ports, S1)).toEqual(before);

        expect(await ports.sessions.deleteSessionData(S2, expiry)).toEqual({ ok: true, value: undefined });
        expect(await ports.sessions.get(S2)).toBeUndefined();
        expect(await ports.audit.list(S2)).toEqual([expiry.auditRecord]);
      });

      it("appends the deletion record even for an unknown session", async () => {
        const ports = await open();
        const unknown = sessionIdOf(7);
        expect(await ports.sessions.deleteSessionData(unknown, { auditRecord: deletion })).toEqual({ ok: true, value: undefined });
        expect(await ports.audit.list(unknown)).toEqual([deletion]);
        expect(await ports.sessions.get(unknown)).toBeUndefined();
      });
    });

    // ------------------------------------------------------------ values in and out

    describe("stored values", () => {
      it("preserves bigint Minor_Units above 2^53 exactly through every store", async () => {
        const ports = await open();
        await withSession(ports, S1);
        const bank = hugeImport("bank", HUGE);
        const ledger = hugeImport("ledger", -HUGE);
        const record = importRecord("import-1", bank);
        await ports.imports.insert(S1, record, IMPORT_POLICY);
        const readImport = await ports.imports.get(S1, "import-1");
        expect(readImport).toEqual(record);
        expect(readImport?.importResult.movements[0]?.signedAmount.minorUnits).toBe(HUGE);

        const base: ReconciliationRun = { ...run("run-1"), bankImport: bank, ledgerImport: ledger };
        await ports.runs.create(S1, runCreation("run-1", uuidOf(1), { run: base }));
        const change = approveChange("run-1", 0, uuidOf(2), base);
        const result = change.nextRun.result;
        const nextRun: ReconciliationRun = {
          ...change.nextRun,
          result: {
            ...result,
            matches: result.matches.map((match) => ({
              ...match,
              evidence: { ...match.evidence, amountDifference: { minorUnits: HUGE + HUGE, currency: "USD", scale: 2 } },
            })),
          },
        };
        expect((await ports.runs.commitChange(S1, { ...change, nextRun })).ok).toBe(true);
        const readRun = await ports.runs.get(S1, "run-1");
        expect(readRun).toEqual(nextRun);
        expect(readRun?.bankImport.movements[0]?.signedAmount.minorUnits).toBe(HUGE);
        expect(readRun?.ledgerImport.movements[0]?.signedAmount.minorUnits).toBe(-HUGE);
        const difference = readRun?.result.matches[0]?.evidence.amountDifference?.minorUnits;
        expect(typeof difference).toBe("bigint");
        expect(difference).toBe(2n * HUGE);
        expect(readRun?.ruleConfig.amountDifferenceLimit).toEqual({ USD: 500n });
      });

      it("never lets callers mutate stored state through arguments or returned values", async () => {
        const ports = await open();
        const session = sessionRecord(S1);
        await ports.sessions.create(session);
        setField(session, "lastActivityAt", "2030-01-01T00:00:00.000Z");
        const readSession = await ports.sessions.get(S1);
        expect(readSession).toEqual(sessionRecord(S1));
        setField(readSession, "lastActivityAt", "2030-01-01T00:00:00.000Z");

        const imported = importRecord("import-1", importResult("bank", 2));
        await ports.imports.insert(S1, imported, IMPORT_POLICY);
        clearArray(imported.importResult.movements);
        const readImport = await ports.imports.get(S1, "import-1");
        clearArray(readImport?.importResult.movements);

        const creation = runCreation("run-1", uuidOf(1));
        await ports.runs.create(S1, creation);
        setField(creation.run, "accountScopeId", "DEMO-ACC-999");
        clearArray(creation.auditRecords);
        setField(creation.idempotency, "payloadHash", "0".repeat(64));

        const change = approveChange("run-1", 0, uuidOf(2));
        await ports.runs.commitChange(S1, change);
        setField(change.nextRun.result.matches[0], "status", "Rejected");
        setField(change.decisions[0], "reason", "Changed after commit");
        clearArray(change.auditRecords);

        const record = explanationRecord("e1");
        await ports.explanations.put(S1, record);
        setField(record.explanation, "summary", "Changed after put");

        const appended: AuditRecord = auditRecord("a1", "export_run");
        await ports.audit.append(S1, appended);
        setField(appended, "outcomeCode", "CHANGED");

        // Mutate everything read once more, then read again.
        clearArray((await ports.runs.get(S1, "run-1"))?.result.matches);
        clearArray(await ports.runs.list(S1));
        clearArray(await ports.decisions.list(S1, "run-1"));
        clearArray(await ports.audit.list(S1));
        setField(await ports.idempotency.get(S1, { operation: "create_run" }, uuidOf(1)), "payloadHash", "1".repeat(64));
        setField(await ports.explanations.get(S1, record.key), "createdAt", "2030-01-01T00:00:00.000Z");

        expect(await ports.sessions.get(S1)).toEqual(sessionRecord(S1));
        expect(await ports.imports.get(S1, "import-1")).toEqual(importRecord("import-1", importResult("bank", 2)));
        const expectedChange = approveChange("run-1", 0, uuidOf(2));
        expect(await ports.runs.get(S1, "run-1")).toEqual(expectedChange.nextRun);
        expect(await ports.runs.list(S1)).toEqual([expectedChange.nextRun]);
        expect(await ports.decisions.list(S1, "run-1")).toEqual(expectedChange.decisions);
        expect(await ports.idempotency.get(S1, { operation: "create_run" }, uuidOf(1))).toEqual(createRunIdempotency("run-1", uuidOf(1)));
        expect(await ports.explanations.get(S1, record.key)).toEqual(explanationRecord("e1"));
        expect(await ports.audit.list(S1)).toEqual([
          ...runCreation("run-1", uuidOf(1)).auditRecords,
          ...expectedChange.auditRecords,
          auditRecord("a1", "export_run"),
        ]);
      });
    });

    // ------------------------------------------------------------ Capacity_Limits

    describe.skipIf(!supportsCapacityLimits)("Capacity_Limits (Requirements 14.9, 15.7)", () => {
      it("refuses a session beyond Max_Active_Sessions, leaves data unchanged and frees the slot on erasure", async () => {
        const ports = await open({ limits: { maxActiveSessions: 2 } });
        await populate(ports, S1);
        await withSession(ports, S2);
        const before = [await observe(ports, S1), await observe(ports, S2)];
        const third = sessionIdOf(3);
        expect(await ports.sessions.create(sessionRecord(third))).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
        expect(await ports.sessions.get(third)).toBeUndefined();
        expect([await observe(ports, S1), await observe(ports, S2)]).toEqual(before);

        await ports.sessions.deleteSessionData(S2, { auditRecord: auditRecord("audit-delete", "delete_session_data") });
        expect(await ports.sessions.create(sessionRecord(third))).toEqual({ ok: true, value: sessionRecord(third) });
      });

      it("refuses an import beyond Max_Stored_Movements across sessions and leaves data unchanged", async () => {
        const ports = await open({ limits: { maxStoredMovements: 3 } });
        await withSession(ports, S1);
        await withSession(ports, S2);
        expect((await ports.imports.insert(S1, importRecord("import-1", importResult("bank", 2)), IMPORT_POLICY)).ok).toBe(true);
        const before = [await observe(ports, S1), await observe(ports, S2)];

        const tooMany = importRecord("import-1", importResult("ledger", 2));
        expect(await ports.imports.insert(S2, tooMany, IMPORT_POLICY)).toEqual({ ok: false, error: "CAPACITY_EXCEEDED" });
        expect(await ports.imports.insert(S1, { ...tooMany, importId: "import-2" }, IMPORT_POLICY)).toEqual({
          ok: false,
          error: "CAPACITY_EXCEEDED",
        });
        expect([await observe(ports, S1), await observe(ports, S2)]).toEqual(before);

        // Exactly at the limit is allowed; erasure frees the movements again.
        expect((await ports.imports.insert(S2, importRecord("import-1", importResult("ledger", 1)), IMPORT_POLICY)).ok).toBe(true);
        await ports.sessions.deleteSessionData(S1, { auditRecord: auditRecord("audit-delete", "delete_session_data") });
        expect((await ports.imports.insert(S2, importRecord("import-2", importResult("bank", 2)), IMPORT_POLICY)).ok).toBe(true);
      });
    });
  });
}
