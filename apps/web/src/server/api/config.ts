import "server-only";

import { RuleConfigSchema, encodeContract } from "@fiscalbridge/financial-contracts";
import { RuleConfigDraftSchema } from "../../forms/rule-config-draft";
import { validationErrorResponse } from "../http/errors";
import { viewJson, type ApiHandler } from "../http/handler";
import { internalError, parseJsonBody, prefixIssues } from "./request";
import { draftFromRuleConfig, ruleConfigFromDraft } from "./rule-config-draft";

/*
 * `POST /api/config/validate` (Requirements 6.13, 11.8, 17.2).
 *
 * Body: the configuration screen draft (`RuleConfigDraft`, JSON): every value
 * as text, amount limits as decimal strings in major units. The server
 * converts the amounts to bigint Minor_Units with the process Currency_Table
 * and checks the result with `checkRuleConfig`. Nothing is stored.
 *
 *   200 { ruleConfig, draft }  ruleConfig: the Rule_Config in its JSON form
 *                              (Minor_Units as strings), ready for the
 *                              `ruleConfig` field of POST /api/runs;
 *                              draft: the normalized draft (canonical decimals,
 *                              upper-case Fee_Keywords) for the form.
 *   400 VALIDATION_FAILED      issues with paths `body.<field>` such as
 *                              `body.dateToleranceDays`, `body.feeMaxAmount.USD`
 *                              or `body.feeKeywords.2`.
 */
export const postConfigValidate: ApiHandler<Record<string, never>> = async (context) => {
  const body = await parseJsonBody(context.request, RuleConfigDraftSchema);
  if (!body.ok) return body.response;
  const { currencyTable } = context.container;
  const checked = ruleConfigFromDraft(body.value, currencyTable);
  if (!checked.ok) return validationErrorResponse(prefixIssues("body", checked.issues));
  const ruleConfig = encodeContract(RuleConfigSchema, checked.value);
  if (!ruleConfig.ok) return internalError(context, "RULE_CONFIG_UNENCODABLE");
  return viewJson({ ruleConfig: ruleConfig.value, draft: draftFromRuleConfig(checked.value, currencyTable) });
};
