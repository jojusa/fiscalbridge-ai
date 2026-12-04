import { AuditRecordSchema, validate, type AuditRecord, type Match, type ReconciliationRun } from "@fiscalbridge/financial-contracts";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BANK_HEADER,
  LEDGER_HEADER,
  NOW,
  OTHER_SESSION,
  SESSION,
  createHarness,
  importLines,
  key,
  runOf,
  type RunHarness,
} from "../../test/run-harness.js";
import {
  DECISION_REPLAYED,
  MATCH_RESTORED,
  MATCH_SUPERSEDED,
  approveMatch,
  rejectMatch,
  reverseMatch,
  type DecideMatchDeps,
  type DecideMatchInput,
} from "./decide-match.js";
import type { IdempotencyRepo } from "../ports.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { sessionActorHash } from "./session.js";

/*
 * Scenario (COP, default Rule_Config):
 *  - X1 ↔ Y1 / Y2: one bank movement with two R3 candidates → Ambiguous_Match,
 *    two Pending_Review sibling Matches.
 *  - REF-B ↔ REF-B: R1_EXACT, Auto_Reconciled.
 *  - REF-C ↔ REF-C: 300.00 vs 299.50 → R4_AMOUNT_DIFFERENCE, Pending_Review.
 *  - P1 ↔ Q1: unique R3_AMOUNT_DATE, Pending_Review.
 */
const BANK = [
  BANK_HEADER,
  "2026-01-05,100.00,X1,Ambiguous bank",
  "2026-01-10,250.00,REF-B,Exact bank",
  "2026-01-15,300.00,REF-C,Difference bank",
  "2026-01-20,400.00,P1,Unique bank",
];
const LEDGER = [
  LEDGER_HEADER,
  "2026-01-05,100.00,,Y1,Ambiguous ledger one",
  "2026-01-06,100.00,,Y2,Ambiguous ledger two",
  "2026-01-10,250.00,,REF-B,Exact ledger",
  "2026-01-15,299.50,,REF-C,Difference ledger",
  "2026-01-21,400.00,,Q1,Unique ledger",
];

let h: RunHarness;
let deps: DecideMatchDeps;
let runId: string;

async function setup(sessionId = SESSION): Promise<string> {
  const bankImportId = await importLines(h, "bank", BANK, { sessionId });
  const ledgerImportId = await importLines(h, "ledger", LEDGER, { sessionId });
  return runOf(h, { bankImportId, ledgerImportId }, { sessionId });
}

beforeEach(async () => {
  h = createHarness();
  deps = { runs: h.store.runs, decisions: h.store.decisions, idempotency: h.store.idempotency, audit: h.audit, clock: h.clock, ids: h.importDeps.ids };
  runId = await setup();
});

async function storedRun(sessionId = SESSION, id = runId): Promise<ReconciliationRun> {
  const run = await h.store.runs.get(sessionId, id);
  if (run === undefined) throw new Error("run missing");
  return run;
}

/** The Match between the bank movement with `bankRef` and the ledger movement with `ledgerRef`. */
function matchOf(run: ReconciliationRun, bankRef: string, ledgerRef: string): Match {
  const bank = run.bankImport.movements.find((m) => m.originalReference === bankRef);
  const ledger = run.ledgerImport.movements.find((m) => m.originalReference === ledgerRef);
  const match = run.result.matches.find(
    (m) => m.bankMovementId === bank?.movementId && m.ledgerMovementId === ledger?.movementId,
  );
  if (match === undefined) throw new Error(`no match ${bankRef} ↔ ${ledgerRef}`);
  return match;
}

async function matchIdOf(bankRef: string, ledgerRef: string): Promise<string> {
  return matchOf(await storedRun(), bankRef, ledgerRef).matchId;
}

function input(matchId: string, overrides: Partial<DecideMatchInput> = {}): DecideMatchInput {
  return { sessionId: SESSION, runId, matchId, reason: "Checked against the statement", expectedRunVersion: 0, idempotencyKey: key(100), ...overrides };
}

function decisionAudit(sessionId = SESSION): AuditRecord[] {
  return (h.audit.records.get(sessionId) ?? []).filter((r) => r.action.endsWith("_match"));
}

function lastAudit(): AuditRecord {
  const record = decisionAudit().at(-1);
  if (record === undefined) throw new Error("no decision audit record");
  return record;
}

describe("scenario sanity", () => {
  it("has the expected engine statuses", async () => {
    const run = await storedRun();
    expect(matchOf(run, "X1", "Y1").status).toBe("Pending_Review");
    expect(matchOf(run, "X1", "Y2").status).toBe("Pending_Review");
    expect(matchOf(run, "REF-B", "REF-B")).toMatchObject({ ruleId: "R1_EXACT", status: "Auto_Reconciled" });
    expect(matchOf(run, "REF-C", "REF-C")).toMatchObject({ ruleId: "R4_AMOUNT_DIFFERENCE", status: "Pending_Review" });
    expect(matchOf(run, "P1", "Q1")).toMatchObject({ ruleId: "R3_AMOUNT_DATE", status: "Pending_Review" });
  });
});

describe("approveMatch (Requirements 8.2, 8.5, 8.11, 9.1)", () => {
  it("approves, supersedes siblings, increments Run_Version and stores everything atomically", async () => {
    const approved = await matchIdOf("X1", "Y1");
    const sibling = await matchIdOf("X1", "Y2");
    const decided = await approveMatch(deps, input(approved, { reason: "  Same invoice  " }));
    if (!decided.ok) throw new Error(`unexpected ${decided.error}`);

    expect(decided.value).toMatchObject({ runVersion: 1, replayed: false });
    expect(decided.value.transitions).toEqual(
      [
        { matchId: approved, from: "Pending_Review", to: "Manually_Reconciled", cause: "decision" },
        { matchId: sibling, from: "Pending_Review", to: "Superseded", cause: "supersede" },
      ].sort((a, b) => (a.matchId < b.matchId ? -1 : 1)),
    );
    const run = await storedRun();
    expect(run).toEqual(decided.value.run);
    expect(run.runVersion).toBe(1);
    expect(matchOf(run, "X1", "Y1").status).toBe("Manually_Reconciled");
    expect(matchOf(run, "X1", "Y2")).toMatchObject({ status: "Superseded", supersededBy: approved });

    const decisions = await h.store.decisions.list(SESSION, runId);
    expect(decisions).toEqual([
      {
        contractVersion: 1,
        kind: "approve",
        matchId: approved,
        reason: "Same invoice",
        actor: sessionActorHash(SESSION),
        timestamp: NOW,
        expectedRunVersion: 0,
        idempotencyKey: key(100),
      },
    ]);
    expect(await h.store.idempotency.get(SESSION, { operation: "manual_decision", runId }, key(100))).toMatchObject({
      outcome: { runId, runVersion: 1, entityIds: [approved] },
    });
    expect(decisionAudit().map((r) => [r.outcomeCode, r.entityIds, r.runVersion])).toEqual([
      ["OK", [runId, approved], 1],
      [MATCH_SUPERSEDED, [runId, approved, sibling], 1],
    ]);
  });

  it("keeps amounts, Evidence and movements unchanged when approving an R4 Match (Requirement 9.3)", async () => {
    const before = await storedRun();
    const r4 = matchOf(before, "REF-C", "REF-C");
    const decided = await approveMatch(deps, input(r4.matchId));
    if (!decided.ok) throw new Error(`unexpected ${decided.error}`);
    const after = await storedRun();
    expect(after.bankImport).toEqual(before.bankImport);
    expect(after.ledgerImport).toEqual(before.ledgerImport);
    expect(matchOf(after, "REF-C", "REF-C")).toEqual({ ...r4, status: "Manually_Reconciled" });
    expect(matchOf(after, "REF-C", "REF-C").evidence.amountDifference).toEqual({ minorUnits: 50n, currency: "COP", scale: 2 });
    expect(Object.keys(after.result.movementStatus)).toEqual(Object.keys(before.result.movementStatus));
    expect(after.result.anomalies).toEqual(before.result.anomalies);
  });

  it("returns MOVEMENT_ALREADY_RECONCILED with no change (Requirement 8.4)", async () => {
    const approved = await matchIdOf("X1", "Y1");
    expect((await approveMatch(deps, input(approved))).ok).toBe(true);
    // Seed an inconsistent sibling back to Pending_Review to reach the guard.
    const seeded = await storedRun();
    seeded.result.matches = seeded.result.matches.map((m) => {
      if (m.status !== "Superseded") return m;
      const restored: Match = { ...m, status: "Pending_Review" };
      delete restored.supersededBy;
      return restored;
    });
    h.store.replaceRun(SESSION, seeded);
    const sibling = matchOf(seeded, "X1", "Y2").matchId;
    const result = await approveMatch(deps, input(sibling, { expectedRunVersion: 1, idempotencyKey: key(101) }));
    expect(result).toEqual({ ok: false, error: "MOVEMENT_ALREADY_RECONCILED" });
    expect(await storedRun()).toEqual(seeded);
    expect(lastAudit()).toMatchObject({ outcomeCode: "MOVEMENT_ALREADY_RECONCILED", runVersion: 1, entityIds: [runId, sibling] });
  });
});

describe("rejectMatch (Requirements 8.2, 8.3)", () => {
  it("rejects a Pending_Review Match without touching others", async () => {
    const target = await matchIdOf("P1", "Q1");
    const before = await storedRun();
    const decided = await rejectMatch(deps, input(target));
    if (!decided.ok) throw new Error(`unexpected ${decided.error}`);
    expect(decided.value.transitions).toEqual([{ matchId: target, from: "Pending_Review", to: "Rejected", cause: "decision" }]);
    const after = await storedRun();
    expect(after.result.matches.filter((m) => m.matchId !== target)).toEqual(before.result.matches.filter((m) => m.matchId !== target));
    expect(lastAudit()).toMatchObject({ action: "reject_match", outcomeCode: "OK", runVersion: 1 });
  });

  it("returns INVALID_TRANSITION with no state change for Auto_Reconciled and for a terminal status", async () => {
    const auto = await matchIdOf("REF-B", "REF-B");
    const before = await storedRun();
    expect(await rejectMatch(deps, input(auto))).toEqual({ ok: false, error: "INVALID_TRANSITION" });
    expect(await approveMatch(deps, input(auto, { idempotencyKey: key(101) }))).toEqual({ ok: false, error: "INVALID_TRANSITION" });
    expect(await storedRun()).toEqual(before);

    const pending = await matchIdOf("P1", "Q1");
    expect((await rejectMatch(deps, input(pending, { idempotencyKey: key(102) }))).ok).toBe(true);
    const rejected = await storedRun();
    expect(await approveMatch(deps, input(pending, { expectedRunVersion: 1, idempotencyKey: key(103) }))).toEqual({
      ok: false,
      error: "INVALID_TRANSITION",
    });
    expect(await reverseMatch(deps, input(pending, { expectedRunVersion: 1, idempotencyKey: key(104) }))).toEqual({
      ok: false,
      error: "INVALID_TRANSITION",
    });
    expect(await storedRun()).toEqual(rejected);
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(1);
  });

  it("returns MATCH_NOT_FOUND for an unknown Match ID (Requirement 9.7)", async () => {
    const before = await storedRun();
    expect(await rejectMatch(deps, input("m-unknown"))).toEqual({ ok: false, error: "MATCH_NOT_FOUND" });
    expect(await storedRun()).toEqual(before);
    expect(lastAudit()).toMatchObject({ outcomeCode: "MATCH_NOT_FOUND", entityIds: [runId, "m-unknown"], runVersion: 0 });
  });
});

describe("reverseMatch (Requirements 8.8, 8.9)", () => {
  it("reverses an Auto_Reconciled Match, keeping it and its Evidence, and frees its movements", async () => {
    const before = await storedRun();
    const auto = matchOf(before, "REF-B", "REF-B");
    const decided = await reverseMatch(deps, input(auto.matchId, { reason: "Wrong pairing" }));
    if (!decided.ok) throw new Error(`unexpected ${decided.error}`);
    const after = await storedRun();
    expect(matchOf(after, "REF-B", "REF-B")).toEqual({ ...auto, status: "Reversed" });
    expect(after.result.movementStatus[auto.bankMovementId]).toBe("Unmatched");
    expect(after.result.movementStatus[auto.ledgerMovementId]).toBe("Unmatched");
    expect(after.result.matches).toHaveLength(before.result.matches.length);
    expect(lastAudit()).toMatchObject({ action: "reverse_match", outcomeCode: "OK", runVersion: 1 });
  });

  it("reverses a Manually_Reconciled Match, restores its superseded sibling and keeps earlier decisions", async () => {
    const approved = await matchIdOf("X1", "Y1");
    const sibling = await matchIdOf("X1", "Y2");
    expect((await approveMatch(deps, input(approved))).ok).toBe(true);
    const reversed = await reverseMatch(deps, input(approved, { expectedRunVersion: 1, idempotencyKey: key(101), reason: "Undo" }));
    if (!reversed.ok) throw new Error(`unexpected ${reversed.error}`);

    expect(reversed.value.runVersion).toBe(2);
    expect(reversed.value.transitions).toContainEqual({ matchId: sibling, from: "Superseded", to: "Pending_Review", cause: "restore" });
    const run = await storedRun();
    expect(matchOf(run, "X1", "Y1").status).toBe("Reversed");
    expect(matchOf(run, "X1", "Y2").status).toBe("Pending_Review");
    expect(matchOf(run, "X1", "Y2").supersededBy).toBeUndefined();
    expect((await h.store.decisions.list(SESSION, runId)).map((d) => [d.kind, d.expectedRunVersion])).toEqual([
      ["approve", 0],
      ["reverse", 1],
    ]);
    expect(decisionAudit().map((r) => [r.action, r.outcomeCode, r.runVersion])).toEqual([
      ["approve_match", "OK", 1],
      ["approve_match", MATCH_SUPERSEDED, 1],
      ["reverse_match", "OK", 2],
      ["reverse_match", MATCH_RESTORED, 2],
    ]);
  });
});

describe("idempotency before version (Requirements 8.12, 9.2, 9.5)", () => {
  it("replays the original outcome even after a later decision moved the Run_Version", async () => {
    const first = await matchIdOf("P1", "Q1");
    const second = await matchIdOf("REF-C", "REF-C");
    const original = await approveMatch(deps, input(first, { idempotencyKey: key(10) }));
    expect((await rejectMatch(deps, input(second, { expectedRunVersion: 1, idempotencyKey: key(11) }))).ok).toBe(true);
    if (!original.ok) throw new Error("approve failed");

    const replayed = await approveMatch(deps, input(first, { idempotencyKey: key(10) }));
    if (!replayed.ok) throw new Error(`unexpected ${replayed.error}`);
    expect(replayed.value).toMatchObject({ replayed: true, runVersion: 1, transitions: [] });
    expect(replayed.value.decision).toEqual(original.value.decision);
    expect(replayed.value.run.runVersion).toBe(2);
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(2);
    expect(lastAudit()).toMatchObject({ outcomeCode: DECISION_REPLAYED, runVersion: 1, entityIds: [runId, first] });
  });

  it("treats a reason that differs only in surrounding spaces as the same payload", async () => {
    const target = await matchIdOf("P1", "Q1");
    expect((await approveMatch(deps, input(target, { reason: "ok" }))).ok).toBe(true);
    const again = await approveMatch(deps, input(target, { reason: "  ok " }));
    expect(again.ok && again.value.replayed).toBe(true);
  });

  it("returns IDEMPOTENCY_KEY_CONFLICT for the same key with a different payload and changes nothing", async () => {
    const target = await matchIdOf("P1", "Q1");
    expect((await approveMatch(deps, input(target))).ok).toBe(true);
    const after = await storedRun();
    expect(await approveMatch(deps, input(target, { reason: "Other reason" }))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await rejectMatch(deps, input(target))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await approveMatch(deps, input(await matchIdOf("REF-C", "REF-C")))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await storedRun()).toEqual(after);
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(1);
    expect(lastAudit().outcomeCode).toBe("IDEMPOTENCY_KEY_CONFLICT");
  });

  it("returns VERSION_CONFLICT for a stale expected Run_Version and changes nothing (Requirement 8.11)", async () => {
    const target = await matchIdOf("P1", "Q1");
    const before = await storedRun();
    expect(await approveMatch(deps, input(target, { expectedRunVersion: 3 }))).toEqual({ ok: false, error: "VERSION_CONFLICT" });
    expect(await storedRun()).toEqual(before);
    expect(lastAudit()).toMatchObject({ outcomeCode: "VERSION_CONFLICT", runVersion: 0 });
    // The key was not consumed: a corrected retry succeeds.
    expect((await approveMatch(deps, input(target, { expectedRunVersion: 0, idempotencyKey: key(101) }))).ok).toBe(true);
  });
});

describe("reason bounds (Requirements 9.1, 9.8)", () => {
  it.each([
    ["empty", ""],
    ["whitespace only", " \t\n "],
    ["501 characters after trimming", ` ${"x".repeat(501)} `],
  ])("rejects a %s reason with REASON_INVALID and no change", async (_label, reason) => {
    const target = await matchIdOf("P1", "Q1");
    const before = await storedRun();
    expect(await approveMatch(deps, input(target, { reason }))).toEqual({ ok: false, error: "REASON_INVALID" });
    expect(await storedRun()).toEqual(before);
    expect(await h.store.decisions.list(SESSION, runId)).toEqual([]);
    expect(lastAudit().outcomeCode).toBe("REASON_INVALID");
  });

  it.each([
    ["1 character", "x", "x"],
    ["500 characters after trimming", `  ${"y".repeat(500)}  `, "y".repeat(500)],
  ])("accepts a %s reason and stores it trimmed", async (_label, reason, stored) => {
    const target = await matchIdOf("P1", "Q1");
    const decided = await approveMatch(deps, input(target, { reason }));
    if (!decided.ok) throw new Error(`unexpected ${decided.error}`);
    expect(decided.value.decision.reason).toBe(stored);
  });
});

describe("concurrency (Requirements 8.13, 8.14)", () => {
  it("lets exactly one of two conflicting concurrent approvals win (shared process locks)", async () => {
    const a = await matchIdOf("X1", "Y1");
    const b = await matchIdOf("X1", "Y2");
    const results = await Promise.all([
      approveMatch(deps, input(a, { idempotencyKey: key(1) })),
      approveMatch(deps, input(b, { idempotencyKey: key(2) })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "VERSION_CONFLICT" }]);
    const run = await storedRun();
    expect(run.runVersion).toBe(1);
    expect(run.result.matches.filter((m) => m.status === "Manually_Reconciled")).toHaveLength(1);
  });

  it("still lets exactly one win when callers do not share locks (adapter version check)", async () => {
    const a = await matchIdOf("X1", "Y1");
    const b = await matchIdOf("X1", "Y2");
    const results = await Promise.all([
      approveMatch({ ...deps, locks: new KeyedMutex() }, input(a, { idempotencyKey: key(1) })),
      approveMatch({ ...deps, locks: new KeyedMutex() }, input(b, { idempotencyKey: key(2) })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "VERSION_CONFLICT" }]);
    expect((await storedRun()).result.matches.filter((m) => m.status === "Manually_Reconciled")).toHaveLength(1);
  });

  it("replays a concurrent retry with the same key instead of failing", async () => {
    const target = await matchIdOf("P1", "Q1");
    const results = await Promise.all([
      approveMatch({ ...deps, locks: new KeyedMutex() }, input(target)),
      approveMatch({ ...deps, locks: new KeyedMutex() }, input(target)),
    ]);
    expect(results.map((r) => r.ok && r.value.replayed).sort()).toEqual([false, true]);
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(1);
  });

  /**
   * Runs `late` whose first Idempotency_Key read misses and is delivered only
   * after `first` has committed with the same key, so `late` then finds the
   * Run_Version already moved (stale key read, Property 22 counterexample).
   */
  async function withStaleKeyRead(first: DecideMatchInput, late: DecideMatchInput) {
    let release: () => void = () => undefined;
    const committed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const staleIdempotency: IdempotencyRepo = {
      get: async (...args) => {
        const record = await h.store.idempotency.get(...args);
        await committed;
        return record;
      },
    };
    const pending = approveMatch({ ...deps, idempotency: staleIdempotency, locks: new KeyedMutex() }, late);
    await new Promise((resolve) => setImmediate(resolve));
    const original = await approveMatch({ ...deps, locks: new KeyedMutex() }, first);
    release();
    return { original, late: await pending };
  }

  it("replays when the key read was stale and the same key's original moved the Run_Version (Requirement 8.12)", async () => {
    const target = await matchIdOf("P1", "Q1");
    const { original, late } = await withStaleKeyRead(input(target), input(target));
    if (!original.ok) throw new Error(original.error);
    expect(late).toEqual({ ok: true, value: { ...original.value, transitions: [], replayed: true } });
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(1);
    expect(lastAudit()).toMatchObject({ outcomeCode: DECISION_REPLAYED, runVersion: 1, entityIds: [runId, target] });
  });

  it("returns IDEMPOTENCY_KEY_CONFLICT when the stale-read key was committed with another payload (Requirement 9.5)", async () => {
    const target = await matchIdOf("P1", "Q1");
    const { original, late } = await withStaleKeyRead(input(target), input(target, { reason: "Another reason" }));
    expect(original.ok).toBe(true);
    expect(late).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(await h.store.decisions.list(SESSION, runId)).toHaveLength(1);
    expect(lastAudit()).toMatchObject({ outcomeCode: "IDEMPOTENCY_KEY_CONFLICT", runVersion: 1 });
  });
});

describe("audit and isolation (Requirements 14.2, 14.3, 16.1, 16.2)", () => {
  it("writes only the Requirement 16.1 fields with the session hash as actor", async () => {
    expect((await approveMatch(deps, input(await matchIdOf("P1", "Q1")))).ok).toBe(true);
    const record = lastAudit();
    expect(Object.keys(record).sort()).toEqual(["action", "actor", "entityIds", "outcomeCode", "recordId", "runVersion", "timestamp"]);
    expect(validate(AuditRecordSchema, record).ok).toBe(true);
    expect(record).toMatchObject({ actor: sessionActorHash(SESSION), timestamp: NOW, action: "approve_match" });
    const serialized = JSON.stringify(decisionAudit());
    expect(serialized).not.toContain(SESSION);
    expect(serialized).not.toContain("Checked against");
  });

  it("validates boundary input; an invalid session ID is not audited", async () => {
    const target = await matchIdOf("P1", "Q1");
    expect(await approveMatch(deps, input(target, { sessionId: "bad id" }))).toEqual({ ok: false, error: "SESSION_ID_INVALID" });
    expect(decisionAudit()).toEqual([]);
    expect(await approveMatch(deps, input(target, { idempotencyKey: "nope" }))).toEqual({ ok: false, error: "IDEMPOTENCY_KEY_INVALID" });
    expect(await approveMatch(deps, input(target, { runId: "bad id" }))).toEqual({ ok: false, error: "RUN_ID_INVALID" });
    expect(await approveMatch(deps, input("bad id"))).toEqual({ ok: false, error: "MATCH_ID_INVALID" });
    expect(await approveMatch(deps, input(target, { expectedRunVersion: -1 }))).toEqual({ ok: false, error: "RUN_VERSION_INVALID" });
    expect(decisionAudit().map((r) => r.outcomeCode)).toEqual([
      "IDEMPOTENCY_KEY_INVALID",
      "RUN_ID_INVALID",
      "MATCH_ID_INVALID",
      "RUN_VERSION_INVALID",
    ]);
  });

  it("reports another session's run as RUN_NOT_FOUND and leaves it unchanged", async () => {
    const target = await matchIdOf("P1", "Q1");
    const before = await storedRun();
    expect(await approveMatch(deps, input(target, { sessionId: OTHER_SESSION }))).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
    expect(await storedRun()).toEqual(before);
    expect(decisionAudit(OTHER_SESSION).map((r) => r.outcomeCode)).toEqual(["RUN_NOT_FOUND"]);
    expect(decisionAudit()).toEqual([]);
  });

  it("keeps keys scoped per session and run", async () => {
    const otherRun = await setup(OTHER_SESSION);
    const mine = await approveMatch(deps, input(await matchIdOf("P1", "Q1")));
    const theirMatch = matchOf(await storedRun(OTHER_SESSION, otherRun), "P1", "Q1").matchId;
    const theirs = await approveMatch(deps, input(theirMatch, { sessionId: OTHER_SESSION, runId: otherRun }));
    expect(mine.ok && !mine.value.replayed).toBe(true);
    expect(theirs.ok && !theirs.value.replayed).toBe(true);
  });

  it("returns SESSION_NOT_FOUND when the session no longer exists", async () => {
    h.sessions.delete(SESSION);
    expect(await approveMatch(deps, input("m-any"))).toEqual({ ok: false, error: "SESSION_NOT_FOUND" });
  });
});
