import "server-only";

import { ImportProfileSchema, RuleConfigSchema, encodeContract, MAX_REASON_LENGTH } from "@fiscalbridge/financial-contracts";
import { MAX_IMPORTS_PER_SESSION, MAX_RUNS_PER_SESSION, PAGE_SIZE } from "@fiscalbridge/reconciliation-application";
import { createDefaultRuleConfig } from "@fiscalbridge/reconciliation-core";
import { MAX_DATA_ROWS, MAX_FILE_BYTES, defaultBankProfile, defaultLedgerProfile } from "@fiscalbridge/reconciliation-importers";
import { serializeClearedSessionCookie } from "../http/session-cookie";
import { viewJson, type ApiHandler } from "../http/handler";
import { internalError, useCaseError } from "./request";

/*
 * Session and configuration endpoints (Requirements 11.8, 11.14, 14.6; design §9).
 *
 *   POST /api/session/delete  "Delete my data": erases every record of the
 *        Demo_Session (imports, runs, decisions, Explanations, idempotency and
 *        audit records), appends the one deletion audit record, and answers 204
 *        with a Set-Cookie that clears the session cookie (Max-Age=0). The proxy
 *        may also refresh the old cookie on the same response; either way the
 *        old ID names no session any more, so the next request starts a fresh
 *        Demo_Session.
 *
 *   GET /api/config/defaults  default Rule_Config (JSON form, Minor_Units as
 *        strings), the Currency_Table, the default Import_Profiles, the
 *        effective AI_Mode (for the "Simulated AI" banner) and the request
 *        limits the screens display.
 */

export const postSessionDelete: ApiHandler<Record<string, never>> = async (context) => {
  const cleared = { status: 204, headers: { "Set-Cookie": serializeClearedSessionCookie(context.container.secureCookies) } };
  // No live session: nothing to erase, and no audit record for an ID that was never stored.
  if (context.anonymous) return new Response(null, cleared);
  const deleted = await context.useCases.deleteSessionData(context.sessionId);
  if (!deleted.ok) return useCaseError(context, deleted.error);
  return new Response(null, cleared);
};

export const getConfigDefaults: ApiHandler<Record<string, never>> = (context) => {
  const { container } = context;
  const ruleConfig = encodeContract(RuleConfigSchema, createDefaultRuleConfig(container.currencyTable));
  const bank = encodeContract(ImportProfileSchema, defaultBankProfile());
  const ledger = encodeContract(ImportProfileSchema, defaultLedgerProfile());
  if (!ruleConfig.ok || !bank.ok || !ledger.ok) return Promise.resolve(internalError(context, "DEFAULTS_UNENCODABLE"));
  return Promise.resolve(
    viewJson({
      aiMode: container.aiMode,
      currencies: container.currencyTable.codes.map((code) => ({ code, scale: container.currencyTable.scales[code] })),
      ruleConfig: ruleConfig.value,
      importProfiles: { bank: bank.value, ledger: ledger.value },
      limits: {
        maxFileBytes: MAX_FILE_BYTES,
        maxDataRows: MAX_DATA_ROWS,
        maxImportsPerSession: MAX_IMPORTS_PER_SESSION,
        maxRunsPerSession: MAX_RUNS_PER_SESSION,
        maxReasonLength: MAX_REASON_LENGTH,
        pageSize: PAGE_SIZE,
      },
    }),
  );
};
