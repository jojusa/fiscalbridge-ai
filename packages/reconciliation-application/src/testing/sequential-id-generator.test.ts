import { describe, expect, it } from "vitest";
import { DemoSessionIdSchema, ImportIdSchema, RecordIdSchema, RunIdSchema, validate } from "@fiscalbridge/financial-contracts";
import { SequentialIdGenerator } from "./sequential-id-generator.js";

describe("SequentialIdGenerator", () => {
  it("produces deterministic, independent session and record sequences", () => {
    const ids = new SequentialIdGenerator();
    expect(ids.sessionId()).toBe("test-session-000000000001");
    expect(ids.recordId()).toBe("test-record-000000000001");
    expect(ids.recordId()).toBe("test-record-000000000002");
    expect(ids.sessionId()).toBe("test-session-000000000002");

    const again = new SequentialIdGenerator();
    expect([again.sessionId(), again.sessionId()]).toEqual(["test-session-000000000001", "test-session-000000000002"]);
  });

  it("emits IDs that satisfy the contracts schemas, for the shortest prefix too", () => {
    for (const prefix of ["test", "x", "demo_A-1"]) {
      const ids = new SequentialIdGenerator(prefix);
      expect(validate(DemoSessionIdSchema, ids.sessionId()).ok).toBe(true);
      const recordId = ids.recordId();
      expect(validate(RecordIdSchema, recordId).ok).toBe(true);
      expect(validate(ImportIdSchema, recordId).ok).toBe(true);
      expect(validate(RunIdSchema, recordId).ok).toBe(true);
    }
  });

  it("never repeats an ID", () => {
    const ids = new SequentialIdGenerator();
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      seen.add(ids.sessionId());
      seen.add(ids.recordId());
    }
    expect(seen.size).toBe(2000);
  });

  it("rejects a prefix outside the allowed grammar", () => {
    expect(() => new SequentialIdGenerator("")).toThrow(RangeError);
    expect(() => new SequentialIdGenerator("-lead")).toThrow(RangeError);
    expect(() => new SequentialIdGenerator("has space")).toThrow(RangeError);
    expect(() => new SequentialIdGenerator("a".repeat(33))).toThrow(RangeError);
  });
});
