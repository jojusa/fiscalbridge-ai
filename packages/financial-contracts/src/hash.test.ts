import { describe, expect, it } from "vitest";
import { canonicalHash, canonicalJson, evidenceHash, hashParts, sha256Hex, type Evidence } from "./index.js";

describe("sha256Hex", () => {
  it("matches the FIPS 180-2 known-answer vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("hashes strings as UTF-8, identical to their bytes", () => {
    const utf8 = new Uint8Array([0x43, 0x6f, 0x6d, 0x69, 0x73, 0x69, 0xc3, 0xb3, 0x6e]); // "Comisión"
    expect(sha256Hex("Comisión")).toBe(sha256Hex(utf8));
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every level and writes bigint as a base-10 string", () => {
    expect(canonicalJson({ b: 1, a: { d: [3n, "x"], c: null }, z: undefined })).toEqual({
      ok: true,
      value: '{"a":{"c":null,"d":["3","x"]},"b":1}',
    });
  });

  it("is independent of key insertion order", () => {
    expect(canonicalHash({ x: 1, y: "2" })).toEqual(canonicalHash({ y: "2", x: 1 }));
  });

  it("rejects values without a portable JSON form", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    let deep: unknown = "leaf";
    for (let i = 0; i < 100; i += 1) deep = [deep];
    for (const value of [1.5, Number.NaN, Number.POSITIVE_INFINITY, [undefined], new Date(0), new Map(), () => 1, Symbol("s"), cyclic]) {
      expect(canonicalJson(value)).toEqual({ ok: false, error: "CANONICAL_JSON_UNSUPPORTED_VALUE" });
    }
    expect(canonicalJson(deep)).toEqual({ ok: false, error: "CANONICAL_JSON_TOO_DEEP" });
  });

  it("hashParts equals the canonical hash of the same string array", () => {
    expect(canonicalHash(["R1_EXACT", "BANK-1", "LEDGER-1"])).toEqual({ ok: true, value: hashParts(["R1_EXACT", "BANK-1", "LEDGER-1"]) });
  });
});

describe("evidenceHash", () => {
  const evidence: Evidence = {
    ruleId: "R4_AMOUNT_DIFFERENCE",
    ruleVersion: 1,
    movementIds: ["BANK-1", "LEDGER-1"],
    comparedFields: { "bank.normalizedReference": "FACT001", referenceMatchKind: "Normalized" },
    amountDifference: { minorUnits: 9_007_199_254_740_993n, currency: "COP", scale: 2 },
    dateDifferenceDays: -2,
    confidenceLevel: "Low",
  };

  it("hashes the JSON form, so key order does not matter", () => {
    const reordered: Evidence = {
      confidenceLevel: "Low",
      dateDifferenceDays: -2,
      amountDifference: { scale: 2, currency: "COP", minorUnits: 9_007_199_254_740_993n },
      comparedFields: { referenceMatchKind: "Normalized", "bank.normalizedReference": "FACT001" },
      movementIds: ["BANK-1", "LEDGER-1"],
      ruleVersion: 1,
      ruleId: "R4_AMOUNT_DIFFERENCE",
    };
    const hash = evidenceHash(evidence);
    expect(hash.ok).toBe(true);
    expect(evidenceHash(reordered)).toEqual(hash);
    expect(hash).toEqual(
      canonicalHash({ ...evidence, amountDifference: { minorUnits: "9007199254740993", currency: "COP", scale: 2 } }),
    );
  });

  it("returns EVIDENCE_INVALID for a value that breaks the schema", () => {
    expect(evidenceHash({ ...evidence, movementIds: [] })).toEqual({ ok: false, error: "EVIDENCE_INVALID" });
  });
});
