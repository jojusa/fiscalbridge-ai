import { IdempotencyKeySchema } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { newIdempotencyKey, readApiFailure } from "./api";
import { clearWorkspace, loadImportRef, loadRuleConfigDraft, saveImportRef, saveRuleConfigDraft, type KeyValueStore } from "./workspace-store";

class MemoryStore implements KeyValueStore {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  get length(): number {
    return this.values.size;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
}

describe("readApiFailure", () => {
  it("reads the API error envelope with its issues", () => {
    const failure = readApiFailure(400, {
      error: { code: "VALIDATION_FAILED", message: "m", issues: [{ path: "body.x", code: "C", message: "t" }, { path: 1 }] },
    });
    expect(failure).toEqual({ status: 400, code: "VALIDATION_FAILED", message: "m", issues: [{ path: "body.x", code: "C", message: "t" }] });
  });

  it("maps any other body to RESPONSE_INVALID", () => {
    expect(readApiFailure(502, "<html>").code).toBe("RESPONSE_INVALID");
  });
});

describe("newIdempotencyKey", () => {
  it("returns a UUIDv4 accepted by IdempotencyKeySchema", () => {
    const key = newIdempotencyKey();
    expect(IdempotencyKeySchema.safeParse(key).success).toBe(true);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newIdempotencyKey()).not.toBe(key);
  });
});

describe("workspace store", () => {
  it("keeps one import per source and ignores malformed values", () => {
    const store = new MemoryStore();
    saveImportRef({ importId: "00000000-0000-4000-8000-000000000001", source: "bank", acceptedRows: 3, totalRows: 4 }, store);
    expect(loadImportRef("bank", store)).toEqual({ importId: "00000000-0000-4000-8000-000000000001", source: "bank", acceptedRows: 3, totalRows: 4 });
    expect(loadImportRef("ledger", store)).toBeUndefined();
    store.setItem("fiscalbridge.import.ledger.v1", "{not json");
    expect(loadImportRef("ledger", store)).toBeUndefined();
    store.setItem("fiscalbridge.import.ledger.v1", JSON.stringify({ importId: "00000000-0000-4000-8000-000000000001", source: "bank" }));
    expect(loadImportRef("ledger", store)).toBeUndefined();
  });

  it("clears every fiscalbridge.* key and leaves other keys ('Delete my data')", () => {
    const store = new MemoryStore();
    saveImportRef({ importId: "00000000-0000-4000-8000-000000000001", source: "bank" }, store);
    saveImportRef({ importId: "00000000-0000-4000-8000-000000000002", source: "ledger" }, store);
    store.setItem("other.app.key", "keep");
    const removed = clearWorkspace(store);
    expect(removed).toBe(2);
    expect(loadImportRef("bank", store)).toBeUndefined();
    expect(loadImportRef("ledger", store)).toBeUndefined();
    expect(store.getItem("other.app.key")).toBe("keep");
  });

  it("stores the Rule_Config draft as text", () => {
    const store = new MemoryStore();
    const draft = {
      version: "2",
      enabledRules: ["R1_EXACT" as const],
      dateToleranceDays: "5",
      r3AutoAccept: false,
      maxCandidatesPerMovement: "20",
      feeKeywords: "FEE",
      amountDifferenceLimit: { USD: "5.00" },
      amountDifferenceLimitBps: { USD: "" },
      feeMaxAmount: { USD: "50.00" },
    };
    saveRuleConfigDraft(draft, store);
    expect(loadRuleConfigDraft(store)).toEqual(draft);
    store.setItem("fiscalbridge.ruleConfigDraft.v1", JSON.stringify({ ...draft, extra: true }));
    expect(loadRuleConfigDraft(store)).toBeUndefined();
  });
});
