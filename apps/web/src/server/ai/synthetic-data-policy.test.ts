import { readFileSync } from "node:fs";
import { sha256Hex, type ReconciliationRun } from "@fiscalbridge/financial-contracts";
import { DEFAULT_ACCOUNT_SCOPE_ID } from "@fiscalbridge/reconciliation-importers";
import { describe, expect, it } from "vitest";
import { createSyntheticDataPolicy, loadCommittedSampleIdentity, type SyntheticSampleIdentity } from "./synthetic-data-policy";

/*
 * The real-AI data policy (FB-AI-REAL-01): a run may reach a real provider only when its bank and
 * ledger imports are byte-identical to the committed synthetic samples and use the demo account
 * scope. Anything else, including a sample edited by one byte, stays local.
 */

const BANK_HASH = "a".repeat(64);
const LEDGER_HASH = "b".repeat(64);
const SCOPE = "DEMO-ACC-001";
const IDENTITY: SyntheticSampleIdentity = { bankFileHash: BANK_HASH, ledgerFileHash: LEDGER_HASH, accountScopeId: SCOPE };

/** Only the fields the policy reads. */
function runOf(overrides: { bank?: string; ledger?: string; scope?: string } = {}): ReconciliationRun {
  return {
    runId: "run-1",
    accountScopeId: overrides.scope ?? SCOPE,
    bankImport: { fileContentHash: overrides.bank ?? BANK_HASH, accountScopeId: overrides.scope ?? SCOPE },
    ledgerImport: { fileContentHash: overrides.ledger ?? LEDGER_HASH, accountScopeId: overrides.scope ?? SCOPE },
  } as unknown as ReconciliationRun;
}

describe("createSyntheticDataPolicy", () => {
  const policy = createSyntheticDataPolicy(() => Promise.resolve(IDENTITY));

  it("authorizes a run built from the synthetic bank and ledger samples", async () => {
    await expect(policy(runOf())).resolves.toBe(true);
  });

  it.each([
    ["a bank file that is not the sample", { bank: "c".repeat(64) }],
    ["a ledger file that is not the sample", { ledger: "c".repeat(64) }],
    ["the bank sample used as the ledger", { bank: LEDGER_HASH, ledger: BANK_HASH }],
    ["another account scope, whose text would reach the prompt", { scope: "ACME-REAL-ACCOUNT-9" }],
  ])("refuses %s", async (_name, overrides) => {
    await expect(policy(runOf(overrides))).resolves.toBe(false);
  });

  it("refuses everything when the samples cannot be read, and tries again on the next request", async () => {
    let reads = 0;
    const flaky = createSyntheticDataPolicy(() => {
      reads++;
      return Promise.resolve(reads === 1 ? undefined : IDENTITY);
    });
    await expect(flaky(runOf())).resolves.toBe(false);
    await expect(flaky(runOf())).resolves.toBe(true);
    await expect(flaky(runOf())).resolves.toBe(true);
    expect(reads).toBe(2);
  });

  it("reads the samples once when they are available", async () => {
    let reads = 0;
    const counting = createSyntheticDataPolicy(() => {
      reads++;
      return Promise.resolve(IDENTITY);
    });
    for (let i = 0; i < 5; i++) await counting(runOf());
    expect(reads).toBe(1);
  });
});

describe("loadCommittedSampleIdentity", () => {
  it("hashes the committed sample files and names the default demo account scope", async () => {
    const identity = await loadCommittedSampleIdentity();
    const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`../../../public/samples/${name}.csv`, import.meta.url)));
    expect(identity).toEqual({
      bankFileHash: sha256Hex(bytes("bank")),
      ledgerFileHash: sha256Hex(bytes("ledger")),
      accountScopeId: DEFAULT_ACCOUNT_SCOPE_ID,
    });
  });
});
