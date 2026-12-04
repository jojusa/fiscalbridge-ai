import { describe, expect, it } from "vitest";
import { checkUniqueMovementIds } from "./input-guards.js";

const ids = (...values: string[]) => values.map((movementId) => ({ movementId }));
const DUPLICATE = { ok: false, error: "DUPLICATE_MOVEMENT_ID" };

describe("checkUniqueMovementIds (Requirement 6.14)", () => {
  it("accepts distinct IDs and empty inputs", () => {
    expect(checkUniqueMovementIds(ids("BANK-1", "BANK-2"), ids("LEDGER-1"))).toEqual({ ok: true, value: undefined });
    expect(checkUniqueMovementIds([], [])).toEqual({ ok: true, value: undefined });
  });

  it("rejects an ID repeated within the bank side", () => {
    expect(checkUniqueMovementIds(ids("BANK-1", "BANK-1"), [])).toStrictEqual(DUPLICATE);
  });

  it("rejects an ID repeated within the ledger side", () => {
    expect(checkUniqueMovementIds([], ids("LEDGER-1", "LEDGER-2", "LEDGER-1"))).toStrictEqual(DUPLICATE);
  });

  it("rejects an ID shared across bank and ledger, in either order", () => {
    expect(checkUniqueMovementIds(ids("X-1"), ids("X-1"))).toStrictEqual(DUPLICATE);
    expect(checkUniqueMovementIds(ids("A", "X-1"), ids("X-1", "B"))).toStrictEqual(DUPLICATE);
  });

  it("treats IDs as case-sensitive exact strings", () => {
    expect(checkUniqueMovementIds(ids("bank-1"), ids("BANK-1")).ok).toBe(true);
  });
});
