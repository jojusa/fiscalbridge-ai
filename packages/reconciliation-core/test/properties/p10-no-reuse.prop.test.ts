/**
 * Feature: fiscalbridge-ai, Property 10: No reuse
 *
 * For all generated inputs, each movement belongs to at most one Match whose
 * Match_Status is Auto_Reconciled or Manually_Reconciled.
 *
 * **Validates: Requirements 7.1**
 * (financial invariant §7: each movement belongs to at most one
 * Auto_Reconciled or Manually_Reconciled Match)
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { MatchStatus, ReconciliationResult } from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

const RECONCILED_STATUSES: ReadonlySet<MatchStatus> = new Set<MatchStatus>(["Auto_Reconciled", "Manually_Reconciled"]);

/** Movement_IDs that appear in more than one reconciled Match, with the offending Match IDs. */
function reusedMovements(result: ReconciliationResult): Map<string, string[]> {
  const byMovement = new Map<string, string[]>();
  for (const match of result.matches) {
    if (!RECONCILED_STATUSES.has(match.status)) continue;
    for (const movementId of [match.bankMovementId, match.ledgerMovementId]) {
      const list = byMovement.get(movementId) ?? [];
      list.push(match.matchId);
      byMovement.set(movementId, list);
    }
  }
  const reused = new Map<string, string[]>();
  for (const [movementId, matchIds] of byMovement) if (matchIds.length > 1) reused.set(movementId, matchIds);
  return reused;
}

function checkNoReuse({ bank, ledger, config }: EngineInput): void {
  const outcome = reconcile(bank, ledger, config, RECONCILE_OPTIONS);
  // Generated inputs are valid engine inputs; an error code here is itself a failure.
  expect(outcome.ok, outcome.ok ? "" : `reconcile returned ${outcome.error}`).toBe(true);
  if (!outcome.ok) return;
  const reused = reusedMovements(outcome.value);
  expect(Object.fromEntries(reused), "movements in more than one reconciled Match").toEqual({});
}

describe("Feature: fiscalbridge-ai, Property 10: No reuse", () => {
  it("each movement belongs to at most one Auto_Reconciled or Manually_Reconciled Match", () => {
    fc.assert(fc.property(engineInputArb(), checkNoReuse), fcConfig);
  });

  it("holds with zero-amount movements flagged for review", () => {
    fc.assert(fc.property(engineInputArb({ zeroAmounts: true }), checkNoReuse), fcConfig);
  });
});
