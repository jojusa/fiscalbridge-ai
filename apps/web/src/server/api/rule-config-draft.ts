import "server-only";

import {
  CONTRACT_VERSION,
  formatMinorUnits,
  parseDecimalString,
  type CurrencyCode,
  type CurrencyTable,
  type RuleConfig,
  type ValidationIssue,
  type ValidationResult,
} from "@fiscalbridge/financial-contracts";
import { checkRuleConfig } from "@fiscalbridge/reconciliation-core";
import type { RuleConfigDraft } from "../../forms/rule-config-draft";

/*
 * Server-side conversion between the configuration screen draft
 * (`forms/rule-config-draft.ts`) and the Rule_Config contract (Requirements
 * 4.9, 6.13, 11.8). Amounts go through `formatMinorUnits` and
 * `parseDecimalString` (bigint only); counts and versions are plain integers.
 */

const CURRENCY_AMOUNT_FIELDS = ["amountDifferenceLimit", "feeMaxAmount"] as const;
const INTEGER_TEXT = /^[0-9]{1,9}$/;

const DECIMAL_ISSUE_CODES = {
  AMOUNT_FORMAT_INVALID: "DECIMAL_INVALID",
  AMOUNT_OUT_OF_RANGE: "DECIMAL_OUT_OF_RANGE",
  PRECISION_EXCEEDS_SCALE: "PRECISION_EXCEEDS_SCALE",
} as const;

function ownEntry<V>(record: Readonly<Record<string, V>> | undefined, key: string): V | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Draft values of a Rule_Config, one entry per Currency_Table currency (blank when not configured). */
export function draftFromRuleConfig(config: RuleConfig, table: CurrencyTable): RuleConfigDraft {
  const amountDifferenceLimit: Record<CurrencyCode, string> = {};
  const amountDifferenceLimitBps: Record<CurrencyCode, string> = {};
  const feeMaxAmount: Record<CurrencyCode, string> = {};
  for (const code of table.codes) {
    const scale = table.scaleOf(code);
    if (!scale.ok) continue;
    const limit = ownEntry(config.amountDifferenceLimit, code);
    const fee = ownEntry(config.feeMaxAmount, code);
    const bps = ownEntry(config.amountDifferenceLimitBps, code);
    amountDifferenceLimit[code] = limit === undefined ? "" : formatMinorUnits(limit, scale.value);
    feeMaxAmount[code] = fee === undefined ? "" : formatMinorUnits(fee, scale.value);
    amountDifferenceLimitBps[code] = bps === undefined ? "" : String(bps);
  }
  return {
    version: String(config.version),
    enabledRules: [...config.enabledRules],
    dateToleranceDays: String(config.dateToleranceDays),
    r3AutoAccept: config.r3AutoAccept,
    maxCandidatesPerMovement: String(config.maxCandidatesPerMovement),
    feeKeywords: config.feeKeywords.join(", "),
    amountDifferenceLimit,
    amountDifferenceLimitBps,
    feeMaxAmount,
  };
}

/**
 * A non-negative integer from plain digits. Otherwise an issue plus the
 * placeholder 0, so the other fields are still checked; any schema issue at the
 * same path is dropped in favour of the conversion issue.
 */
function integerOf(text: string, path: string, issues: ValidationIssue[]): number {
  const trimmed = text.trim();
  if (INTEGER_TEXT.test(trimmed)) return Number(trimmed);
  issues.push({ path, code: "INTEGER_INVALID", message: "Enter a whole number" });
  return 0;
}

function compareIssues(a: ValidationIssue, b: ValidationIssue): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/**
 * Converts a draft into a Rule_Config and checks it with `checkRuleConfig`
 * (contract ranges and Currency_Table keys). Issue paths are relative to the
 * draft (`dateToleranceDays`, `feeMaxAmount.USD`, `feeKeywords.2`); a path
 * with a conversion issue does not get a second schema issue. Fee_Keywords are
 * split on commas and line breaks, trimmed and upper-cased. Never throws.
 */
export function ruleConfigFromDraft(draft: RuleConfigDraft, table: CurrencyTable): ValidationResult<RuleConfig> {
  const issues: ValidationIssue[] = [];

  const amounts: Record<(typeof CURRENCY_AMOUNT_FIELDS)[number], Record<CurrencyCode, bigint>> = {
    amountDifferenceLimit: {},
    feeMaxAmount: {},
  };
  for (const field of CURRENCY_AMOUNT_FIELDS) {
    for (const [code, raw] of Object.entries(draft[field])) {
      const path = `${field}.${code}`;
      const scale = table.scaleOf(code);
      if (!scale.ok) {
        issues.push({ path, code: "CURRENCY_UNSUPPORTED", message: `Currency ${code} is not in the Currency_Table` });
        continue;
      }
      const text = raw.trim();
      if (text === "") continue;
      const parsed = parseDecimalString(text, scale.value);
      if (parsed.ok) amounts[field][code] = parsed.value;
      else issues.push({ path, code: DECIMAL_ISSUE_CODES[parsed.error], message: "Enter a decimal amount such as 5000.00" });
    }
  }

  const bps: Record<CurrencyCode, number> = {};
  for (const [code, raw] of Object.entries(draft.amountDifferenceLimitBps)) {
    const path = `amountDifferenceLimitBps.${code}`;
    if (!table.has(code)) {
      issues.push({ path, code: "CURRENCY_UNSUPPORTED", message: `Currency ${code} is not in the Currency_Table` });
      continue;
    }
    if (raw.trim() === "") continue;
    bps[code] = integerOf(raw, path, issues);
  }

  const feeKeywords = draft.feeKeywords
    .split(/[\n,]/)
    .map((keyword) => keyword.trim().toUpperCase())
    .filter((keyword) => keyword !== "");

  const config: RuleConfig = {
    contractVersion: CONTRACT_VERSION,
    version: integerOf(draft.version, "version", issues),
    enabledRules: [...draft.enabledRules],
    dateToleranceDays: integerOf(draft.dateToleranceDays, "dateToleranceDays", issues),
    amountDifferenceLimit: amounts.amountDifferenceLimit,
    ...(Object.keys(bps).length > 0 ? { amountDifferenceLimitBps: bps } : {}),
    r3AutoAccept: draft.r3AutoAccept,
    maxCandidatesPerMovement: integerOf(draft.maxCandidatesPerMovement, "maxCandidatesPerMovement", issues),
    feeKeywords,
    feeMaxAmount: amounts.feeMaxAmount,
    groupMatching: false,
  };

  const checked = checkRuleConfig(config, table);
  if (issues.length === 0) return checked;
  const converted = new Set(issues.map((issue) => issue.path));
  const remaining = checked.ok ? [] : checked.issues.filter((issue) => !converted.has(issue.path));
  return { ok: false, issues: [...issues, ...remaining].sort(compareIssues) };
}
