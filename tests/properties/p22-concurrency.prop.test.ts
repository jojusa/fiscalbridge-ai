/**
 * Feature: fiscalbridge-ai, Property 22: Concurrency single-winner
 *
 * For all generated sets of concurrent Manual_Decisions submitted with the same
 * expected Run_Version, exactly one decision succeeds, the others return
 * VERSION_CONFLICT, and no movement belongs to two Auto_Reconciled or
 * Manually_Reconciled Matches (Requirement 8.14). Also exercises the guard
 * order and atomic commit of Requirements 8.11-8.13.
 *
 * Wiring: the real use cases (`importMovements`, `createRun`, `approveMatch`,
 * `rejectMatch`, `reverseMatch`) over the real In_Memory_Adapter, with
 * `FixedClock` and `SequentialIdGenerator`. This file lives in the root
 * `tests/` because `reconciliation-application` may not import
 * `reconciliation-persistence`.
 *
 * Per generated case:
 * 1. Import a fixed small scenario and create a run (Run_Version 0): two
 *    Ambiguous_Match groups (one bank vs two ledger, two bank vs one ledger),
 *    R1 and R2 Auto_Reconciled Matches, one R4 and one unique R3 Pending_Review
 *    Match.
 * 2. Apply 0-3 random decisions sequentially, so the concurrent phase starts
 *    from varied states (Manually_Reconciled, Superseded, Rejected, Reversed).
 *    Call the resulting state S at Run_Version v.
 * 3. Fire 2-8 decision requests with `Promise.all`, all with expected
 *    Run_Version v, random kinds and Match IDs (including an unknown ID) and
 *    distinct Idempotency_Keys, except that some requests are exact copies
 *    (same key, same payload) of an earlier one. The Port calls go through a
 *    fast-check scheduler, so each case explores a different interleaving.
 *    Lock mode `shared`: one KeyedMutex for all requests. Lock mode
 *    `separate`: one KeyedMutex per request, so only the adapter's atomic
 *    expected-version check protects the run.
 *
 * Oracle: `applyDecision` (reconciliation-core) on S gives each request's
 * sequential outcome. "Eligible" = would succeed on S.
 * - Exactly one key group wins when at least one request is eligible, none
 *   otherwise. The winner is eligible. Its members all return ok with Run_Version
 *   v + 1 and the same Manual_Decision; exactly one is not a replay.
 * - Every other request returns VERSION_CONFLICT, or (only if ineligible) the
 *   error it gets sequentially on S.
 * - Stored state: Run_Version v + successes; the run equals S with the winner's
 *   `applyDecision` result (or S unchanged); stored Manual_Decisions are the
 *   prefix ones plus the winner's; only the winner's key is recorded; no
 *   movement is in two Auto_Reconciled or Manually_Reconciled Matches.
 *
 * Workspace packages resolve through their `exports` (built `dist`); build
 * first (`npm run build` or `tsc -b`).
 *
 * **Validates: Requirements 8.14, 8.11, 8.12, 8.13**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Match, ManualDecision, ReconciliationRun } from "@fiscalbridge/financial-contracts";
import { applyDecision, type TransitionDecisionKind } from "@fiscalbridge/reconciliation-core";
import { defaultBankProfile, defaultLedgerProfile } from "@fiscalbridge/reconciliation-importers";
import {
  KeyedMutex,
  approveMatch,
  createRun,
  createSession,
  importMovements,
  rejectMatch,
  reverseMatch,
  testing,
  type AuditLogRepo,
  type DecideMatchDeps,
  type DecideMatchInput,
  type IdempotencyRepo,
  type ManualDecisionRepo,
  type RunRepo,
} from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter, type InMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";
import { fcConfig } from "../../test-support/fc-config.js";

const NOW = "2026-12-01T08:00:00.000Z";
const SCOPE = "DEMO-ACC-001";
const UNKNOWN_MATCH_ID = "m-unknown";
const REASON = "Checked against the statement";

const BANK = [
  "date,amount,reference,description",
  "2026-01-05,100.00,X1,Ambiguous bank one",
  "2026-02-05,200.00,X2,Ambiguous bank two",
  "2026-02-06,200.00,X3,Ambiguous bank three",
  "2026-03-10,250.00,REF-B,Exact bank",
  "2026-04-10,275.00,REF-D,Reference bank",
  "2026-05-15,300.00,REF-C,Difference bank",
  "2026-06-20,400.00,P1,Unique bank",
];
const LEDGER = [
  "date,debit,credit,reference,description",
  "2026-01-05,100.00,,Y1,Ambiguous ledger one",
  "2026-01-06,100.00,,Y2,Ambiguous ledger two",
  "2026-02-05,200.00,,Y3,Ambiguous ledger three",
  "2026-03-10,250.00,,REF-B,Exact ledger",
  "2026-04-12,275.00,,REF-D,Reference ledger",
  "2026-05-15,299.50,,REF-C,Difference ledger",
  "2026-06-21,400.00,,Q1,Unique ledger",
];

const BANK_PROFILE = defaultBankProfile({ date: "date", amount: "amount", reference: "reference", description: "description" });
const LEDGER_PROFILE = defaultLedgerProfile({
  date: "date",
  debit: "debit",
  credit: "credit",
  reference: "reference",
  description: "description",
});

const DECIDE = { approve: approveMatch, reject: rejectMatch, reverse: reverseMatch } as const;
const KINDS: readonly TransitionDecisionKind[] = ["approve", "reject", "reverse"];

type DecideResult = Awaited<ReturnType<typeof approveMatch>>;

/** A fixed, valid Idempotency_Key (UUID) per index. */
function key(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

// ---------------------------------------------------------------- setup

interface World {
  readonly adapter: InMemoryAdapter;
  readonly clock: testing.FixedClock;
  readonly ids: testing.SequentialIdGenerator;
  readonly sessionId: string;
  readonly runId: string;
}

function baseDeps(world: World): DecideMatchDeps {
  const { adapter, clock, ids } = world;
  return { runs: adapter.runs, decisions: adapter.decisions, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids };
}

async function createWorld(): Promise<World> {
  const adapter = createInMemoryAdapter();
  const clock = new testing.FixedClock(NOW);
  const ids = new testing.SequentialIdGenerator("p22");
  const session = await createSession({ sessions: adapter.sessions, clock, ids });
  if (!session.ok) throw new Error(`createSession failed: ${session.error}`);
  const sessionId = session.value.sessionId;
  const importDeps = { imports: adapter.imports, audit: adapter.audit, clock, ids };
  const encoder = new TextEncoder();
  const importOne = async (source: "bank" | "ledger", lines: readonly string[]): Promise<string> => {
    const imported = await importMovements(importDeps, {
      sessionId,
      source,
      bytes: encoder.encode(lines.join("\n")),
      profile: source === "bank" ? BANK_PROFILE : LEDGER_PROFILE,
      accountScopeId: SCOPE,
    });
    if (!imported.ok) throw new Error(`${source} import failed: ${imported.error}`);
    return imported.value.importId;
  };
  const bankImportId = await importOne("bank", BANK);
  const ledgerImportId = await importOne("ledger", LEDGER);
  const created = await createRun(
    { imports: adapter.imports, runs: adapter.runs, idempotency: adapter.idempotency, audit: adapter.audit, clock, ids },
    { sessionId, bankImportId, ledgerImportId, idempotencyKey: key(1) },
  );
  if (!created.ok) throw new Error(`createRun failed: ${created.error}`);
  return { adapter, clock, ids, sessionId, runId: created.value.run.runId };
}

async function storedRun(world: World): Promise<ReconciliationRun> {
  const run = await world.adapter.runs.get(world.sessionId, world.runId);
  if (run === undefined) throw new Error("run missing");
  return run;
}

async function storedDecisions(world: World): Promise<readonly ManualDecision[]> {
  return world.adapter.decisions.list(world.sessionId, world.runId);
}

/** Match IDs ordered by ID, then the unknown ID. */
function matchPool(run: ReconciliationRun): readonly string[] {
  return [...run.result.matches.map((m) => m.matchId).sort(), UNKNOWN_MATCH_ID];
}

/** Ports whose every call waits for the scheduler before reaching the adapter. */
function scheduledDeps(world: World, s: fc.Scheduler): Omit<DecideMatchDeps, "locks"> {
  const { adapter } = world;
  /** Delays `call` (the adapter operation itself) until the scheduler releases it. */
  const gated = async <T>(label: string, call: () => Promise<T>): Promise<T> => {
    await s.schedule(Promise.resolve(), label);
    return call();
  };
  const runs: RunRepo = {
    get: (...args) => gated("runs.get", () => adapter.runs.get(...args)),
    list: (...args) => gated("runs.list", () => adapter.runs.list(...args)),
    count: (...args) => gated("runs.count", () => adapter.runs.count(...args)),
    create: (...args) => gated("runs.create", () => adapter.runs.create(...args)),
    commitChange: (...args) => gated("runs.commitChange", () => adapter.runs.commitChange(...args)),
  };
  const decisions: ManualDecisionRepo = {
    list: (...args) => gated("decisions.list", () => adapter.decisions.list(...args)),
  };
  const idempotency: IdempotencyRepo = {
    get: (...args) => gated("idempotency.get", () => adapter.idempotency.get(...args)),
  };
  const audit: AuditLogRepo = {
    append: (...args) => gated("audit.append", () => adapter.audit.append(...args)),
    canAppend: (...args) => gated("audit.canAppend", () => adapter.audit.canAppend(...args)),
    list: (...args) => gated("audit.list", () => adapter.audit.list(...args)),
  };
  return { runs, decisions, idempotency, audit, clock: world.clock, ids: world.ids };
}

// ---------------------------------------------------------------- generators

interface DecisionSpec {
  readonly kind: TransitionDecisionKind;
  /** Index into the Match ID pool, taken modulo its length. */
  readonly matchIndex: number;
}

interface RequestSpec extends DecisionSpec {
  /** When set (and not the first request), copy an earlier request: same key and payload. */
  readonly duplicateOf: number | undefined;
}

const decisionArb: fc.Arbitrary<DecisionSpec> = fc.record({
  kind: fc.constantFrom(...KINDS),
  matchIndex: fc.nat({ max: 63 }),
});

const requestArb: fc.Arbitrary<RequestSpec> = fc.record({
  kind: fc.constantFrom(...KINDS),
  matchIndex: fc.nat({ max: 63 }),
  duplicateOf: fc.option(fc.nat({ max: 7 }), { nil: undefined, freq: 3 }),
});

const caseArb = fc.record({
  prefix: fc.array(decisionArb, { maxLength: 3 }),
  requests: fc.array(requestArb, { minLength: 2, maxLength: 8 }),
  lockMode: fc.constantFrom("shared" as const, "separate" as const),
});

// ---------------------------------------------------------------- the property

interface Request {
  readonly group: number;
  readonly kind: TransitionDecisionKind;
  readonly input: DecideMatchInput;
}

/** Sequential outcome of a request on state S: ok, or the error code it gets. */
type Expected = { readonly ok: true; readonly result: ReconciliationRun["result"] } | { readonly ok: false; readonly error: string };

function expectedOn(run: ReconciliationRun, request: Request): Expected {
  const applied = applyDecision(
    run.result,
    { kind: request.kind, matchId: request.input.matchId },
    { bank: run.bankImport.movements, ledger: run.ledgerImport.movements },
  );
  return applied.ok ? { ok: true, result: applied.value.result } : { ok: false, error: applied.error };
}

function expectNoReuse(run: ReconciliationRun): void {
  const owner = new Map<string, string>();
  for (const match of run.result.matches) {
    if (match.status !== "Auto_Reconciled" && match.status !== "Manually_Reconciled") continue;
    for (const movementId of [match.bankMovementId, match.ledgerMovementId]) {
      expect(owner.get(movementId), `${movementId} reconciled by ${match.matchId} and ${owner.get(movementId) ?? ""}`).toBeUndefined();
      owner.set(movementId, match.matchId);
    }
  }
}

const coverage = { withEligible: 0, noEligible: 0, separateRaces: 0, winnerReplays: 0, staleReadConflicts: 0 };

async function applyPrefix(world: World, pool: readonly string[], prefix: readonly DecisionSpec[]): Promise<void> {
  const deps = baseDeps(world);
  for (const [index, spec] of prefix.entries()) {
    const run = await storedRun(world);
    await DECIDE[spec.kind](deps, {
      sessionId: world.sessionId,
      runId: world.runId,
      matchId: pool[spec.matchIndex % pool.length] ?? UNKNOWN_MATCH_ID,
      reason: REASON,
      expectedRunVersion: run.runVersion,
      idempotencyKey: key(1000 + index),
    });
  }
}

function buildRequests(world: World, pool: readonly string[], version: number, specs: readonly RequestSpec[]): Request[] {
  const requests: Request[] = [];
  for (const [index, spec] of specs.entries()) {
    const original = spec.duplicateOf === undefined || index === 0 ? undefined : requests[spec.duplicateOf % index];
    if (original !== undefined) {
      requests.push(original);
      continue;
    }
    requests.push({
      group: index,
      kind: spec.kind,
      input: {
        sessionId: world.sessionId,
        runId: world.runId,
        matchId: pool[spec.matchIndex % pool.length] ?? UNKNOWN_MATCH_ID,
        reason: REASON,
        expectedRunVersion: version,
        idempotencyKey: key(2000 + index),
      },
    });
  }
  return requests;
}

type Case = typeof caseArb extends fc.Arbitrary<infer T> ? T : never;

async function checkSingleWinner(s: fc.Scheduler, { prefix, requests: specs, lockMode }: Case): Promise<void> {
  const world = await createWorld();
  const pool = matchPool(await storedRun(world));
  await applyPrefix(world, pool, prefix);

  const before = await storedRun(world);
  const decisionsBefore = await storedDecisions(world);
  const version = before.runVersion;
  const requests = buildRequests(world, pool, version, specs);
  const expectedByGroup = new Map<number, Expected>(requests.map((r) => [r.group, expectedOn(before, r)]));
  const eligibleGroups = [...expectedByGroup].filter(([, e]) => e.ok).map(([group]) => group);

  // Fire everything at once; the scheduler releases Port calls in a random order.
  const ports = scheduledDeps(world, s);
  const shared = new KeyedMutex();
  const pending = Promise.all(
    requests.map((r) => DECIDE[r.kind]({ ...ports, locks: lockMode === "shared" ? shared : new KeyedMutex() }, r.input)),
  );
  const results: readonly DecideResult[] = await s.waitFor(pending);

  // Group outcomes by Idempotency_Key group.
  const byGroup = new Map<number, DecideResult[]>();
  for (const [index, result] of results.entries()) {
    const group = requests[index]?.group ?? -1;
    byGroup.set(group, [...(byGroup.get(group) ?? []), result]);
  }
  const winners = [...byGroup].filter(([, outcomes]) => outcomes.some((o) => o.ok)).map(([group]) => group);

  // Exactly one winner when something is eligible, none otherwise.
  expect(winners, "winning key groups").toHaveLength(eligibleGroups.length > 0 ? 1 : 0);
  const winner = winners[0];
  let winnerDecision: ManualDecision | undefined;
  for (const [group, outcomes] of byGroup) {
    const expected = expectedByGroup.get(group);
    if (expected === undefined) throw new Error(`no oracle for group ${String(group)}`);
    if (group === winner) {
      expect(expected.ok, `winner group ${String(group)} is eligible on S`).toBe(true);
      const oks = outcomes.flatMap((o) => (o.ok ? [o.value] : []));
      expect(oks, `every member of the winner group succeeds or replays`).toHaveLength(outcomes.length);
      expect(oks.filter((o) => !o.replayed), "exactly one non-replayed success").toHaveLength(1);
      for (const o of oks) {
        expect(o.runVersion, "winner Run_Version").toBe(version + 1);
        expect(o.decision, "same Manual_Decision for every member").toEqual(oks[0]?.decision);
      }
      if (oks.length > 1) coverage.winnerReplays += 1;
      winnerDecision = oks[0]?.decision;
    } else {
      const allowed = expected.ok ? ["VERSION_CONFLICT"] : ["VERSION_CONFLICT", expected.error];
      for (const o of outcomes) {
        expect(o.ok, `group ${String(group)} must not succeed`).toBe(false);
        if (!o.ok) {
          expect(allowed, `group ${String(group)} error ${o.error}`).toContain(o.error);
          if (!expected.ok && o.error === "VERSION_CONFLICT") coverage.staleReadConflicts += 1;
        }
      }
    }
  }

  // Stored state.
  const after = await storedRun(world);
  const decisionsAfter = await storedDecisions(world);
  const winnerGroup = winner === undefined ? undefined : expectedByGroup.get(winner);
  if (winnerGroup?.ok === true && winnerDecision !== undefined) {
    expect(after, "run = S with the winner's decision applied").toEqual({ ...before, runVersion: version + 1, result: winnerGroup.result });
    expect(decisionsAfter, "decisions = prefix + winner").toEqual([...decisionsBefore, winnerDecision]);
    expect(winnerDecision.expectedRunVersion).toBe(version);
  } else {
    expect(after, "run unchanged without a winner").toEqual(before);
    expect(decisionsAfter, "no new decision without a winner").toEqual(decisionsBefore);
  }
  for (const group of byGroup.keys()) {
    const request = requests.find((r) => r.group === group);
    if (request === undefined) continue;
    const record = await world.adapter.idempotency.get(
      world.sessionId,
      { operation: "manual_decision", runId: world.runId },
      request.input.idempotencyKey,
    );
    expect(record !== undefined, `key of group ${String(group)} stored iff it won`).toBe(group === winner);
    if (record !== undefined) expect(record.outcome.runVersion).toBe(version + 1);
  }
  expectNoReuse(after);

  if (eligibleGroups.length > 0) coverage.withEligible += 1;
  else coverage.noEligible += 1;
  if (lockMode === "separate" && eligibleGroups.length > 1) coverage.separateRaces += 1;
}

describe("Feature: fiscalbridge-ai, Property 22: Concurrency single-winner", () => {
  it("scenario has the expected engine statuses", async () => {
    const world = await createWorld();
    const run = await storedRun(world);
    const byRefs = (bankRef: string, ledgerRef: string): Match | undefined => {
      const bank = run.bankImport.movements.find((m) => m.originalReference === bankRef);
      const ledger = run.ledgerImport.movements.find((m) => m.originalReference === ledgerRef);
      return run.result.matches.find((m) => m.bankMovementId === bank?.movementId && m.ledgerMovementId === ledger?.movementId);
    };
    expect(run.runVersion).toBe(0);
    expect(run.result.matches).toHaveLength(8);
    expect(byRefs("X1", "Y1")?.status).toBe("Pending_Review");
    expect(byRefs("X1", "Y2")?.status).toBe("Pending_Review");
    expect(byRefs("X2", "Y3")?.status).toBe("Pending_Review");
    expect(byRefs("X3", "Y3")?.status).toBe("Pending_Review");
    expect(byRefs("REF-B", "REF-B")).toMatchObject({ ruleId: "R1_EXACT", status: "Auto_Reconciled" });
    expect(byRefs("REF-D", "REF-D")).toMatchObject({ ruleId: "R2_REFERENCE", status: "Auto_Reconciled" });
    expect(byRefs("REF-C", "REF-C")).toMatchObject({ ruleId: "R4_AMOUNT_DIFFERENCE", status: "Pending_Review" });
    expect(byRefs("P1", "Q1")).toMatchObject({ ruleId: "R3_AMOUNT_DATE", status: "Pending_Review" });
    expect(run.result.anomalies.filter((a) => a.type === "Ambiguous_Match")).toHaveLength(2);
  });

  it("of concurrent decisions at one expected Run_Version exactly one eligible decision wins", async () => {
    for (const name of Object.keys(coverage) as (keyof typeof coverage)[]) coverage[name] = 0;
    await fc.assert(fc.asyncProperty(fc.scheduler(), caseArb, checkSingleWinner), { ...fcConfig, includeErrorInReport: true });
    // The generator reaches the interesting cases.
    expect(coverage.withEligible, "cases with an eligible request").toBeGreaterThan(0);
    expect(coverage.noEligible, "cases without an eligible request").toBeGreaterThan(0);
    expect(coverage.separateRaces, "separate-lock races between eligible requests").toBeGreaterThan(0);
    expect(coverage.winnerReplays, "duplicates of the winner that replay").toBeGreaterThan(0);
  });
});
