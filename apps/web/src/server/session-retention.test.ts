import { readFileSync } from "node:fs";
import type { AiTimerPort } from "@fiscalbridge/anomaly-analysis";
import type { MovementSource } from "@fiscalbridge/financial-contracts";
import { testing } from "@fiscalbridge/reconciliation-application";
import { proposeProfileAndMapping, readCsv } from "@fiscalbridge/reconciliation-importers";
import { describe, expect, it } from "vitest";
import { createAppContainer } from "./composition";
import { createLogger } from "./logger";
/*
 * Retention of the Audit_Log through the composition root (FB-RELEASE-PREP-01): session churn (sweeper
 * and "Delete my data") keeps the deletion records of erased sessions bounded, and a live session's
 * Audit_Log is never touched. The tests of the bound itself are in the persistence package.
 */
const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
/** Timer that never fires: this test uses no AI. */
const NEVER: AiTimerPort = { setTimeout: () => undefined, clearTimeout: () => undefined };
function sample(source: MovementSource): Uint8Array {
  return readFileSync(new URL(`../../public/samples/${source}.csv`, import.meta.url));
}
function defaultProfile(bytes: Uint8Array, source: MovementSource): unknown {
  const parsed = readCsv(bytes, ",");
  if (!parsed.ok) throw new Error(`${source}: readCsv failed with ${parsed.error}`);
  return proposeProfileAndMapping(parsed.value.header.fields, source).profile;
}
describe("Audit_Log retention under session churn", () => {  it("keeps the deletion records of erased sessions bounded and never touches a live session's Audit_Log", async () => {
    const clock = new testing.FixedClock("2026-12-01T08:00:00.000Z");
    const logger = createLogger({ now: () => clock.nowUtc(), write: () => undefined });
    const container = createAppContainer({ env: {}, clock, logger, timer: NEVER, capacityLimits: { maxRetainedDeletionRecords: 4 } });
    const { useCases, persistence } = container;

    const keeper = await useCases.createSession();
    if (!keeper.ok) throw new Error(`createSession failed: ${keeper.error}`);
    const bytes = sample("bank");
    const imported = await useCases.importMovements({
      sessionId: keeper.value.sessionId,
      source: "bank",
      bytes,
      profile: defaultProfile(bytes, "bank"),
      accountScopeId: ACCOUNT_SCOPE_ID,
    });
    expect(imported.ok).toBe(true);
    const keeperAudit = await persistence.audit.list(keeper.value.sessionId);
    expect(keeperAudit.length).toBeGreaterThan(0);

    // 20 sessions that expire (swept) and 10 that the user erases, while the keeper stays active.
    for (let n = 0; n < 30; n += 1) {
      const created = await useCases.createSession();
      if (!created.ok) throw new Error(`createSession failed: ${created.error}`);
      if (n % 3 === 2) {
        expect((await useCases.deleteSessionData(created.value.sessionId)).ok).toBe(true);
        continue;
      }
      // The keeper is active every 15 minutes; the new session is idle for exactly the 30-minute TTL.
      expect((await useCases.touchSession(keeper.value.sessionId)).ok).toBe(true);
      clock.advance({ minutes: 15 });
      expect((await useCases.touchSession(keeper.value.sessionId)).ok).toBe(true);
      clock.advance({ minutes: 15 });
      await container.sweepOnce();
      expect(persistence.usage().retainedDeletionRecords).toBeLessThanOrEqual(4);
    }

    const usage = persistence.usage();
    expect(usage.retainedDeletionRecords).toBe(4);
    expect(usage.activeSessions).toBe(1);
    expect(await persistence.audit.list(keeper.value.sessionId)).toEqual(keeperAudit);
  });
});
