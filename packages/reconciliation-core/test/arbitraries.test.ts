/**
 * Sanity checks for the shared engine generators (Requirement 7.13): samples
 * are valid engine inputs and the stress features the engine properties rely
 * on actually occur.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MovementSchema,
  encodeContract,
  validate,
  type Movement,
  type ReconciliationResult,
} from "@fiscalbridge/financial-contracts";
import { fcConfig } from "../../../test-support/fc-config.js";
import { checkRuleConfig, reconcile } from "../src/index.js";
import {
  ARBITRARY_CURRENCY_TABLE,
  CANONICAL_REFERENCES,
  RECONCILE_OPTIONS,
  TWO_POW_53,
  engineInputArb,
  magnitudesFor,
  normalizeReference,
  permutedEngineInputArb,
  referenceVariantArb,
  renderReference,
  ruleConfigArb,
  type EngineInput,
} from "./arbitraries.js";

const SAMPLES = 300;

function sample<T>(arb: fc.Arbitrary<T>, numRuns = SAMPLES): T[] {
  return fc.sample(arb, { seed: fcConfig.seed, numRuns });
}

function expectValidMovement(m: Movement): void {
  const encoded = encodeContract(MovementSchema, m);
  expect(encoded.ok, JSON.stringify(encoded.ok ? "" : encoded.issues)).toBe(true);
  if (!encoded.ok) return;
  const decoded = validate(MovementSchema, JSON.parse(JSON.stringify(encoded.value)));
  expect(decoded.ok, JSON.stringify(decoded.ok ? "" : decoded.issues)).toBe(true);
  if (decoded.ok) expect(decoded.value).toEqual(m);
  expect(m.normalizedReference).toBe(normalizeReference(m.originalReference));
}

function reconcileOk(input: EngineInput): ReconciliationResult {
  const result = reconcile(input.bank, input.ledger, input.config, RECONCILE_OPTIONS);
  if (!result.ok) throw new Error(`reconcile failed: ${result.error}`);
  return result.value;
}

function absMinor(m: Movement): bigint {
  const v = m.signedAmount.minorUnits;
  return v < 0n ? -v : v;
}

describe("engine generators", () => {
  it("render reference spellings that normalize to the canonical reference", () => {
    const pairs = sample(fc.tuple(fc.constantFrom(...CANONICAL_REFERENCES), referenceVariantArb));
    let changed = 0;
    for (const [canonical, variant] of pairs) {
      const text = renderReference(canonical, variant);
      expect(normalizeReference(text)).toBe(canonical);
      if (text.trim() !== canonical) changed += 1;
    }
    expect(changed).toBeGreaterThan(0);
    expect(normalizeReference(renderReference("INV001", { lower: true, accents: true, fullwidth: false, separator: "-", pad: true }))).toBe("INV001");
    expect(renderReference("INV001", { lower: false, accents: true, fullwidth: false, separator: "", pad: false })).toBe("ÍÑV001");
  });

  it("keep magnitudes within Amount_Text_Limits and above 2^53 where the Scale allows", () => {
    for (const scale of [0, 2, 3] as const) {
      const limit = 10n ** BigInt(15 + scale);
      const values = magnitudesFor(scale);
      for (const v of values) {
        expect(v > 0n).toBe(true);
        expect(v + 1_000_000n < limit).toBe(true);
      }
      expect(values.some((v) => v > TWO_POW_53)).toBe(scale >= 2);
    }
  });

  it("generate valid Rule_Configs biased to small candidate caps", () => {
    const configs = sample(ruleConfigArb());
    for (const config of configs) {
      expect(checkRuleConfig(config, ARBITRARY_CURRENCY_TABLE).ok).toBe(true);
    }
    expect(configs.some((c) => c.maxCandidatesPerMovement <= 5)).toBe(true);
    expect(configs.some((c) => c.amountDifferenceLimitBps !== undefined)).toBe(true);
    expect(configs.some((c) => c.r3AutoAccept)).toBe(true);
  });

  it("generate valid engine inputs that exercise every stress feature", () => {
    const seen = new Set<string>();
    const mark = (feature: string, condition: boolean): void => {
      if (condition) seen.add(feature);
    };

    for (const input of sample(engineInputArb())) {
      const all = [...input.bank, ...input.ledger];
      expect(new Set(all.map((m) => m.movementId)).size).toBe(all.length);
      expect(input.bank.length).toBeLessThanOrEqual(40);
      expect(input.ledger.length).toBeLessThanOrEqual(40);
      for (const m of all) {
        expectValidMovement(m);
        expect(m.signedAmount.minorUnits).not.toBe(0n);
      }
      for (const m of input.bank) expect(m.movementId.startsWith("BANK-")).toBe(true);
      for (const m of input.ledger) expect(m.movementId.startsWith("LEDGER-")).toBe(true);

      const result = reconcileOk(input);
      const types = new Set(result.anomalies.map((a) => a.type));
      for (const t of types) seen.add(`anomaly:${t}`);
      for (const match of result.matches) {
        seen.add(`rule:${match.ruleId}`);
        seen.add(`status:${match.status}`);
      }
      mark(
        "saturated",
        result.anomalies.some(
          (a) => a.type === "Ambiguous_Match" && (a.evidence.candidateTotal ?? 0) > (a.evidence.candidateMovementIds?.length ?? 0),
        ),
      );
      mark("above-2^53", all.some((m) => absMinor(m) > TWO_POW_53));
      mark("several-scopes", new Set(all.map((m) => m.accountScopeId)).size > 1);
      mark("several-currencies", new Set(all.map((m) => m.signedAmount.currency)).size > 1);
      mark("scale-0", all.some((m) => m.signedAmount.scale === 0));
      mark("scale-3", all.some((m) => m.signedAmount.scale === 3));
      mark("empty-side", input.bank.length === 0 || input.ledger.length === 0);
      mark("empty-reference", all.some((m) => m.normalizedReference === "" && m.originalReference !== ""));
      mark(
        "opposite-directions-equal-reference",
        input.bank.some((b) =>
          input.ledger.some((l) => b.normalizedReference !== "" && b.normalizedReference === l.normalizedReference && b.direction !== l.direction),
        ),
      );
      mark(
        "reference-differs-only-in-removed-characters",
        all.some((a) =>
          all.some((b) => a.normalizedReference !== "" && a.normalizedReference === b.normalizedReference && a.originalReference.trim() !== b.originalReference.trim()),
        ),
      );
      mark(
        "identical-amounts",
        input.bank.length >= 2 && new Set(input.bank.map((m) => `${m.signedAmount.currency}|${m.signedAmount.minorUnits.toString()}`)).size === 1,
      );
    }

    const expected = [
      "anomaly:Ambiguous_Match",
      "anomaly:Potential_Duplicate",
      "anomaly:Reference_Collision",
      "anomaly:Currency_Mismatch",
      "anomaly:Amount_Difference",
      "anomaly:Possible_Bank_Fee",
      "anomaly:Unmatched_Bank_Movement",
      "anomaly:Unmatched_Ledger_Movement",
      "rule:R1_EXACT",
      "rule:R2_REFERENCE",
      "rule:R3_AMOUNT_DATE",
      "rule:R4_AMOUNT_DIFFERENCE",
      "status:Auto_Reconciled",
      "status:Pending_Review",
      "saturated",
      "above-2^53",
      "several-scopes",
      "several-currencies",
      "scale-0",
      "scale-3",
      "empty-side",
      "empty-reference",
      "opposite-directions-equal-reference",
      "reference-differs-only-in-removed-characters",
      "identical-amounts",
    ];
    expect(expected.filter((f) => !seen.has(f))).toEqual([]);
  });

  it("generate zero-amount movements flagged AMOUNT_ZERO only when asked", () => {
    let zeros = 0;
    for (const input of sample(engineInputArb({ zeroAmounts: true }), 150)) {
      for (const m of [...input.bank, ...input.ledger]) {
        expectValidMovement(m);
        if (m.signedAmount.minorUnits === 0n) {
          zeros += 1;
          expect(m.reviewFlags).toEqual(["AMOUNT_ZERO"]);
        }
      }
      reconcileOk(input);
    }
    expect(zeros).toBeGreaterThan(0);
  });

  it("permute bank and ledger without changing their contents", () => {
    let reordered = 0;
    for (const { input, permuted } of sample(permutedEngineInputArb(), 100)) {
      expect(permuted.config).toBe(input.config);
      const ids = (ms: readonly Movement[]) => ms.map((m) => m.movementId);
      expect([...ids(permuted.bank)].sort()).toEqual([...ids(input.bank)].sort());
      expect([...ids(permuted.ledger)].sort()).toEqual([...ids(input.ledger)].sort());
      if (ids(permuted.bank).join() !== ids(input.bank).join()) reordered += 1;
    }
    expect(reordered).toBeGreaterThan(0);
  });
});
