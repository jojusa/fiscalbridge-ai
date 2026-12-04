import { readFileSync } from "node:fs";
import type { ImportProfile } from "@fiscalbridge/financial-contracts";
import {
  defaultBankProfile,
  defaultLedgerProfile,
  proposeProfileAndMapping,
  readCsv,
} from "@fiscalbridge/reconciliation-importers";
import { FixedClock, SequentialIdGenerator } from "../src/testing/index.js";
import { createRun, type CreateRunDeps } from "../src/use-cases/create-run.js";
import { importMovements, type ImportMovementsDeps } from "../src/use-cases/import-movements.js";
import type { QueryDeps } from "../src/use-cases/query-results.js";
import { FakeAuditLogRepo, FakeImportRepo } from "./fake-import-repos.js";
import { FakeRunStore } from "./fake-run-repos.js";

/** Wiring of the fakes and deterministic ports shared by run creation and query tests. */
export interface RunHarness {
  readonly sessions: Set<string>;
  readonly imports: FakeImportRepo;
  readonly audit: FakeAuditLogRepo;
  readonly store: FakeRunStore;
  readonly clock: FixedClock;
  readonly importDeps: ImportMovementsDeps;
  readonly runDeps: CreateRunDeps;
  readonly queryDeps: QueryDeps;
}

export const NOW = "2026-12-01T08:00:00.000Z";
export const SESSION = "s-session-000000000001";
export const OTHER_SESSION = "s-session-000000000002";
export const SCOPE = "DEMO-ACC-001";

export function createHarness(): RunHarness {
  const sessions = new Set([SESSION, OTHER_SESSION]);
  const audit = new FakeAuditLogRepo(sessions);
  const imports = new FakeImportRepo(sessions, undefined, audit);
  const store = new FakeRunStore(sessions, audit);
  const clock = new FixedClock(NOW);
  const ids = new SequentialIdGenerator("t");
  return {
    sessions,
    imports,
    audit,
    store,
    clock,
    importDeps: { imports, audit, clock, ids },
    runDeps: { imports, runs: store.runs, idempotency: store.idempotency, audit, clock, ids },
    queryDeps: { runs: store.runs, decisions: store.decisions },
  };
}

const encoder = new TextEncoder();

/** Simple bank CSV (`date,amount,reference,description`) imported with the Default_Bank_Profile. */
export const BANK_HEADER = "date,amount,reference,description";
/** Simple ledger CSV (`date,debit,credit,reference,description`) imported with the Default_Ledger_Profile. */
export const LEDGER_HEADER = "date,debit,credit,reference,description";

/** Profile for the simple headers; a `currency` header column is mapped when present. */
function simpleProfile(source: "bank" | "ledger", header: string): ImportProfile {
  const currency = header.split(",").includes("currency") ? { currency: "currency" } : {};
  return source === "bank"
    ? defaultBankProfile({ date: "date", amount: "amount", reference: "reference", description: "description", ...currency })
    : defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description", ...currency });
}

/** Imports `lines` (header first) into the session and returns the import ID. */
export async function importLines(
  harness: RunHarness,
  source: "bank" | "ledger",
  lines: readonly string[],
  options: { readonly sessionId?: string; readonly accountScopeId?: string } = {},
): Promise<string> {
  const imported = await importMovements(harness.importDeps, {
    sessionId: options.sessionId ?? SESSION,
    source,
    bytes: encoder.encode(lines.join("\n")),
    profile: simpleProfile(source, lines[0] ?? ""),
    accountScopeId: options.accountScopeId ?? SCOPE,
  });
  if (!imported.ok) throw new Error(`import failed: ${imported.error}`);
  return imported.value.importId;
}

const DEMO_DIR = new URL("../../../fixtures/demo/", import.meta.url);

/** Imports the committed demo CSVs with their proposed default profiles. */
export async function importDemo(
  harness: RunHarness,
  options: { readonly sessionId?: string; readonly ledgerScope?: string } = {},
): Promise<{ bankImportId: string; ledgerImportId: string }> {
  const importOne = async (source: "bank" | "ledger", scope: string): Promise<string> => {
    const bytes = new Uint8Array(readFileSync(new URL(`${source}.csv`, DEMO_DIR)));
    const parsed = readCsv(bytes, ",");
    if (!parsed.ok) throw new Error(`readCsv failed: ${parsed.error}`);
    const { profile } = proposeProfileAndMapping(parsed.value.header.fields, source);
    const imported = await importMovements(harness.importDeps, {
      sessionId: options.sessionId ?? SESSION,
      source,
      bytes,
      profile,
      accountScopeId: scope,
    });
    if (!imported.ok) throw new Error(`demo import failed: ${imported.error}`);
    return imported.value.importId;
  };
  return {
    bankImportId: await importOne("bank", SCOPE),
    ledgerImportId: await importOne("ledger", options.ledgerScope ?? SCOPE),
  };
}

/** Creates a run from two imports of `SESSION` (or `sessionId`) and returns its Run ID. */
export async function runOf(
  harness: RunHarness,
  imports: { readonly bankImportId: string; readonly ledgerImportId: string },
  options: { readonly sessionId?: string; readonly keyIndex?: number } = {},
): Promise<string> {
  const created = await createRun(harness.runDeps, {
    sessionId: options.sessionId ?? SESSION,
    ...imports,
    idempotencyKey: key(options.keyIndex ?? 1),
  });
  if (!created.ok) throw new Error(`createRun failed: ${created.error}`);
  return created.value.run.runId;
}

/** A fixed, valid Idempotency_Key (UUID) per index. */
export function key(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}
