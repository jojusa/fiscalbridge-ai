import { describe, expect, it } from "vitest";
import { SHORT_ID_MAX_LENGTH, abbreviateId, movementLabel } from "./identifier";

const HASH = "3fa91c07d5e24b8a9c1f6e0d2b7a4c53e8f1a96d0b3c7e2f5a84d1c69b0e7f2a";

describe("abbreviateId", () => {
  it("shortens a 64-character hash to head, ellipsis and tail", () => {
    expect(abbreviateId(HASH)).toBe("3fa91c…7f2a");
    expect(abbreviateId(HASH).length).toBeLessThan(SHORT_ID_MAX_LENGTH);
  });

  it("keeps the type prefix of BANK-, LEDGER-, MCH- and ANM- identifiers", () => {
    expect(abbreviateId(`BANK-${HASH}`)).toBe("BANK-3fa9…7f2a");
    expect(abbreviateId(`LEDGER-${HASH}`)).toBe("LEDGER-3fa9…7f2a");
    expect(abbreviateId(`MCH-${HASH}`)).toBe("MCH-3fa9…7f2a");
    expect(abbreviateId(`ANM-${HASH}`)).toBe("ANM-3fa9…7f2a");
  });

  it("shortens a UUID without a type prefix", () => {
    expect(abbreviateId("6f5b26ab-8643-4598-9434-9bf30f30c73d")).toBe("6f5b26…c73d");
  });

  it("keeps short identifiers whole", () => {
    expect(abbreviateId("DEMO-TX-000001")).toBe("DEMO-TX-000001");
    expect(abbreviateId("")).toBe("");
  });

  it("never loses the identity of two different hashes that share a prefix", () => {
    const other = `${HASH.slice(0, 40)}${"0".repeat(24)}`;
    expect(abbreviateId(HASH)).not.toBe(abbreviateId(other));
  });
});

describe("movementLabel", () => {
  it("prefers the External_ID of the file", () => {
    expect(movementLabel({ movementId: HASH, externalId: "DEMO-TX-000007" })).toBe("DEMO-TX-000007");
  });

  it("falls back to the short Movement_ID when there is no External_ID", () => {
    expect(movementLabel({ movementId: HASH })).toBe("3fa91c…7f2a");
    expect(movementLabel({ movementId: HASH, externalId: "  " })).toBe("3fa91c…7f2a");
  });
});
