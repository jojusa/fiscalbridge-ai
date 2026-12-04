/**
 * Regression for Feature: fiscalbridge-ai, Property 22: Concurrency single-winner.
 *
 * Counterexample (FC_SEED=987654321, path "11:0:1:1:1:1:3:3:4:5:4:4:4:4:4:4"):
 * five concurrent approvals of one Match under separate lock tables, one of
 * them an exact copy (same Idempotency_Key, same payload) of another.
 *
 * Interleaving reproduced here deterministically:
 * 1. The duplicate D reads its Idempotency_Key: not stored yet.
 * 2. The original O runs to completion and commits (Run_Version 0 → 1),
 *    storing the key.
 * 3. D reads the run: Run_Version 1 ≠ expected 0, so `decideMatch` step 4
 *    returns VERSION_CONFLICT without re-reading the key.
 *
 * Expected (Requirements 8.12, 9.2, 8.14): D is the same logical decision as
 * O, which succeeded, so D replays O's outcome (`replayed: true`, Run_Version
 * 1, same Manual_Decision), exactly as it already does when the conflict is
 * detected later, by `RunRepo.commitChange`.
 *
 * **Validates: Requirements 8.12, 8.14, 9.2**
 */
import { describe, expect, it } from "vitest";
import { defaultBankProfile, defaultLedgerProfile } from "@fiscalbridge/reconciliation-importers";
import {
  KeyedMutex,
  approveMatch,
  createRun,
  createSession,
  importMovements,
  testing,
  type DecideMatchDeps,
  type DecideMatchInput,
  type IdempotencyRepo,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";

const NOW = "2026-12-01T08:00:00.000Z";
const SCOPE = "DEMO-ACC-001";

function key(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

describe("Property 22 regression: concurrent duplicate with a stale Idempotency_Key read", () => {
  it("replays the original outcome instead of returning VERSION_CONFLICT", async () => {
    const adapter = createInMemoryAdapter();
    const clock = new testing.FixedClock(NOW);
    const ids = new testing.SequentialIdGenerator("p22r");
    const session = await createSession({ sessions: adapter.sessions, clock, ids });
    if (!session.ok) throw new Error(session.error);
    const sessionId = session.value.sessionId;
    const encoder = new TextEncoder();
    const importDeps = { imports: adapter.imports, audit: adapter.audit, clock, ids };
    const bank = await importMovements(importDeps, {
      sessionId,
      source: "bank",
      bytes: encoder.encode("date,amount,reference,description\n2026-06-20,400.00,P1,Unique bank"),
      profile: defaultBankProfile({ date: "date", amount: "amount", reference: "reference", description: "description" }),
      accountScopeId: SCOPE,
    });
    const ledger = await importMovements(importDeps, {
      sessionId,
      source: "ledger",
      bytes: encoder.encode("date,debit,credit,reference,description\n2026-06-21,400.00,,Q1,Unique ledger"),
      profile: defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description" }),
      accountScopeId: SCOPE,
    });
    if (!bank.ok || !ledger.ok) throw new Error("import failed");
    const created = await createRun(
      { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids },
      { sessionId, bankImportId: bank.value.importId, ledgerImportId: ledger.value.importId, idempotencyKey: key(1) },
    );
    if (!created.ok) throw new Error(created.error);
    const run = created.value.run;
    const match = run.result.matches[0];
    expect(match).toMatchObject({ ruleId: "R3_AMOUNT_DATE", status: "Pending_Review" });
    if (match === undefined) throw new Error("no match");

    const deps: DecideMatchDeps = {
      runs: adapter.runs,
      decisions: adapter.decisions,
      idempotency: adapter.idempotency,
      audit: adapter.audit,
      clock,
      ids,
    };
    const input: DecideMatchInput = {
      sessionId,
      runId: run.runId,
      matchId: match.matchId,
      reason: "Checked against the statement",
      expectedRunVersion: 0,
      idempotencyKey: key(2000),
    };

    // D's key read happens now (miss) but is delivered only after O has committed.
    let releaseKeyRead: () => void = () => undefined;
    const originalCommitted = new Promise<void>((resolve) => {
      releaseKeyRead = resolve;
    });
    const staleIdempotency: IdempotencyRepo = {
      get: async (...args) => {
        const record = await adapter.idempotency.get(...args);
        await originalCommitted;
        return record;
      },
    };
    const duplicate = approveMatch({ ...deps, idempotency: staleIdempotency, locks: new KeyedMutex() }, input);
    // Let D reach its key read before O starts.
    await new Promise((resolve) => setImmediate(resolve));
    const original = await approveMatch({ ...deps, locks: new KeyedMutex() }, input);
    releaseKeyRead();
    const replay = await duplicate;

    if (!original.ok) throw new Error(`original failed: ${original.error}`);
    expect(original.value).toMatchObject({ replayed: false, runVersion: 1 });
    expect(replay.ok ? "replayed" : replay.error, "outcome of the concurrent duplicate").toBe("replayed");
    expect(replay).toMatchObject({ ok: true, value: { replayed: true, runVersion: 1, decision: original.value.decision } });
    expect(await adapter.decisions.list(sessionId, run.runId)).toHaveLength(1);
  });
});
