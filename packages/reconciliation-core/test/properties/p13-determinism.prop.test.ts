/**
 * Feature: fiscalbridge-ai, Property 13: Determinism
 *
 * For all generated inputs, running the Reconciliation_Engine twice produces
 * deep-equal Reconciliation_Results. Checked three ways on every sample:
 *  - two calls on the same input objects are deep-equal (`toStrictEqual`);
 *  - a call on a deep-cloned input (fresh objects, same values) is
 *    deep-equal to the first;
 *  - the contract JSON serialization of every successful result is
 *    byte-identical across the three calls.
 * `reconcile` must also leave its inputs unchanged.
 *
 * **Validates: Requirements 7.4**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ReconciliationResultSchema, serializeContract } from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { reconcile } from "../../src/index.js";
import { RECONCILE_OPTIONS, engineInputArb, type EngineInput } from "../arbitraries.js";

type EngineOutcome = ReturnType<typeof reconcile>;

/**
 * Structural deep copy of plain JSON-like data (objects, arrays, primitives,
 * bigint): fresh objects, same values. Local because the core test project
 * carries no Node or DOM typings for `structuredClone`.
 */
function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((element: unknown) => deepClone(element)) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(value)) copy[key] = deepClone(property);
    return copy as T;
  }
  return value;
}

function run(input: EngineInput): EngineOutcome {
  return reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
}

/** Contract JSON of a successful result; a failed result serializes as its error code. */
function serialized(outcome: EngineOutcome): string {
  if (!outcome.ok) return `ERROR:${outcome.error}`;
  const json = serializeContract(ReconciliationResultSchema, outcome.value);
  if (!json.ok) throw new Error(`ReconciliationResult does not serialize: ${JSON.stringify(json.issues)}`);
  return json.value;
}

describe("Feature: fiscalbridge-ai, Property 13: Determinism", () => {
  it("identical inputs yield deep-equal and byte-identical Reconciliation_Results without mutating the input", () => {
    let okRuns = 0;
    fc.assert(
      fc.property(engineInputArb(), (input) => {
        const before = deepClone(input);
        const clone = deepClone(input);
        expect(clone.bank).not.toBe(input.bank);

        const first = run(input);
        const second = run(input);
        const fromClone = run(clone);

        expect(second).toStrictEqual(first);
        expect(fromClone).toStrictEqual(first);

        const firstJson = serialized(first);
        expect(serialized(second)).toBe(firstJson);
        expect(serialized(fromClone)).toBe(firstJson);

        expect(input).toStrictEqual(before);
        expect(clone).toStrictEqual(before);

        if (first.ok) okRuns += 1;
      }),
      fcConfig,
    );
    // Guard against a vacuous pass: generated inputs are valid, so results succeed.
    expect(okRuns).toBeGreaterThan(0);
  });
});
