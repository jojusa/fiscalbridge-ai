import "server-only";

import { sha256Hex, type ReconciliationRun } from "@fiscalbridge/financial-contracts";
import { DEFAULT_ACCOUNT_SCOPE_ID } from "@fiscalbridge/reconciliation-importers";
import { readDemoSampleBytes } from "../demo-samples";

/*
 * Real-AI data policy (FB-AI-REAL-01, financial invariant 10, steering "product").
 *
 * The public demo may run a real model only on synthetic data the owner authorized. A visitor can
 * also import their own CSV files, and that content must never be sent to a provider. The policy
 * is content-based, so it needs no flag that a request could set or a record that could be
 * forged: a run is authorized only when
 *   - its bank import is byte-identical to the committed `public/samples/bank.csv`,
 *   - its ledger import is byte-identical to the committed `public/samples/ledger.csv`, and
 *   - its Account_Scope_ID is the demo scope (a visitor-chosen scope is text that would reach
 *     the prompt).
 * Identity is the SHA-256 file content hash the importer already stores in each Import_Result. A
 * sample edited by one byte, a different file, or another scope is not authorized. A visitor who
 * downloads the sample and imports it unchanged gets the same synthetic content, so that is
 * authorized too.
 *
 * Fail closed: when the sample files cannot be read, nothing is authorized, and the next request
 * tries again. Only a successful read is remembered for the process.
 */

/** What identifies the authorized synthetic data. */
export interface SyntheticSampleIdentity {
  readonly bankFileHash: string;
  readonly ledgerFileHash: string;
  readonly accountScopeId: string;
}

export type SyntheticSampleLoader = () => Promise<SyntheticSampleIdentity | undefined>;

/** The identity of the committed synthetic samples, or undefined when a sample file is unreadable. */
export async function loadCommittedSampleIdentity(): Promise<SyntheticSampleIdentity | undefined> {
  const bank = await readDemoSampleBytes("bank");
  const ledger = await readDemoSampleBytes("ledger");
  if (bank === undefined || ledger === undefined) return undefined;
  return { bankFileHash: sha256Hex(bank), ledgerFileHash: sha256Hex(ledger), accountScopeId: DEFAULT_ACCOUNT_SCOPE_ID };
}

/** The policy `requestExplanation` calls with the stored run. */
export function createSyntheticDataPolicy(load: SyntheticSampleLoader = loadCommittedSampleIdentity): (run: ReconciliationRun) => Promise<boolean> {
  let identity: SyntheticSampleIdentity | undefined;
  return async (run) => {
    identity ??= await load();
    if (identity === undefined) return false;
    return (
      run.bankImport.fileContentHash === identity.bankFileHash &&
      run.ledgerImport.fileContentHash === identity.ledgerFileHash &&
      run.accountScopeId === identity.accountScopeId &&
      run.bankImport.accountScopeId === identity.accountScopeId &&
      run.ledgerImport.accountScopeId === identity.accountScopeId
    );
  };
}
