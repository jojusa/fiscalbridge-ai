import "server-only";

import { sha256Hex, type MovementSource } from "@fiscalbridge/financial-contracts";
import { readDemoSampleBytes } from "../demo-samples";
import { errorResponse } from "../http/errors";
import { viewJson, type ApiHandler } from "../http/handler";
import { proposeForCsv, type ProfileProposal } from "./csv-profile";
import { internalError, useCaseError } from "./request";

/*
 * `POST /api/demo`: "Try instant demo" (Requirement 12.5; design §9, §10).
 *
 * 1. Reads the committed sample CSVs `public/samples/bank.csv` and
 *    `public/samples/ledger.csv` (written by the Demo_Generator). The paths are
 *    fixed in code; nothing in the request names a file (Requirement 17.7).
 *    The bytes and the proposed profiles are cached for the process.
 * 2. Imports both with their proposed default Import_Profiles. Re-import
 *    deduplication (Requirement 5.11) returns the existing imports on a second
 *    click, so repeated clicks never use up the 20-import session limit.
 * 3. Creates the run with the default Rule_Config and an Idempotency_Key
 *    derived from the two import IDs (a UUIDv8 built from SHA-256). A repeated
 *    click therefore replays the session's existing demo run (as currently
 *    stored, including any decisions already made) instead of creating a new
 *    one, so the 20-run session limit is not consumed. "Delete my data" starts
 *    over with a fresh session.
 * 4. Answers 201 (new run) or 200 (existing run) with the run ID, the
 *    Run_Version, the import IDs and the dashboard view, so the client can show
 *    the dashboard without another request.
 */

type DemoSample = { readonly bytes: Uint8Array; readonly proposal: ProfileProposal };

const DEMO_SOURCES: readonly MovementSource[] = ["bank", "ledger"];

const cache = new Map<MovementSource, DemoSample>();

/** The sample file and its proposed default profile, or undefined when the file is missing or unreadable. */
export async function loadDemoSample(source: MovementSource): Promise<DemoSample | undefined> {
  const cached = cache.get(source);
  if (cached !== undefined) return cached;
  const bytes = await readDemoSampleBytes(source);
  if (bytes === undefined) return undefined;
  const proposal = proposeForCsv(bytes, source, ",");
  if (!proposal.ok) return undefined;
  const sample = { bytes, proposal: proposal.value };
  cache.set(source, sample);
  return sample;
}

/** Idempotency_Key of the demo run of two imports: a UUIDv8 from the SHA-256 of the import IDs. */
export function demoRunIdempotencyKey(bankImportId: string, ledgerImportId: string): string {
  const hex = sha256Hex(`fiscalbridge-demo-run|v1|${bankImportId}|${ledgerImportId}`);
  const variant = "89ab".charAt(Number.parseInt(hex.charAt(16), 16) % 4);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const postDemo: ApiHandler<Record<string, never>> = async (context) => {
  const { sessionId, useCases } = context;
  const importIds: Partial<Record<MovementSource, string>> = {};
  for (const source of DEMO_SOURCES) {
    const sample = await loadDemoSample(source);
    if (sample === undefined) return internalError(context, "DEMO_SAMPLES_UNAVAILABLE");
    const { profile } = sample.proposal;
    const imported = await useCases.importMovements({
      sessionId,
      source,
      bytes: sample.bytes,
      profile,
      accountScopeId: profile.defaultAccountScopeId,
    });
    if (!imported.ok) return useCaseError(context, imported.error);
    importIds[source] = imported.value.importId;
  }
  const bankImportId = importIds.bank;
  const ledgerImportId = importIds.ledger;
  if (bankImportId === undefined || ledgerImportId === undefined) return errorResponse("INTERNAL_ERROR");

  const created = await useCases.createRun({
    sessionId,
    bankImportId,
    ledgerImportId,
    idempotencyKey: demoRunIdempotencyKey(bankImportId, ledgerImportId),
  });
  if (!created.ok) return useCaseError(context, created.error);
  const { run } = created.value;

  const dashboard = await useCases.getDashboard({ sessionId, runId: run.runId });
  if (!dashboard.ok) return useCaseError(context, dashboard.error);
  return viewJson(
    { runId: run.runId, runVersion: run.runVersion, created: created.value.created, bankImportId, ledgerImportId, dashboard: dashboard.value },
    { status: created.value.created ? 201 : 200, headers: { Location: `/api/runs/${encodeURIComponent(run.runId)}` } },
  );
};
