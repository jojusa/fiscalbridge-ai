import {
  CONTRACT_VERSION,
  DEFAULT_CURRENCY_TABLE,
  RULE_IDS,
  RuleConfigSchema,
  encodeContract,
  err,
  ok,
  parseDecimalString,
  validate,
  type CurrencyCode,
  type CurrencyTable,
  type Result,
  type RuleConfig,
  type ValidationIssue,
  type ValidationResult,
} from "@fiscalbridge/financial-contracts";

/** Error code returned by the engine for any Rule_Config validation failure (Requirement 6.13). */
export type RuleConfigErrorCode = "RULE_CONFIG_INVALID";

/** Default Fee_Keywords (Requirement 6.12), already in Normalized_Reference form. */
export const DEFAULT_FEE_KEYWORDS: readonly string[] = Object.freeze([
  "COMISION",
  "COMMISSION",
  "FEE",
  "GMF",
  "4X1000",
  "CHARGE",
]);

/**
 * Per-currency demo defaults of Requirement 6.12, as canonical decimal strings in
 * major units (no trailing zeros, so they convert at any Scale that can hold them).
 * Converted to Minor_Units with the Scale of the process Currency_Table.
 */
export const DEFAULT_CURRENCY_LIMITS: Readonly<
  Record<CurrencyCode, { readonly amountDifferenceLimit: string; readonly feeMaxAmount: string }>
> = Object.freeze({
  COP: Object.freeze({ amountDifferenceLimit: "5000", feeMaxAmount: "50000" }),
  USD: Object.freeze({ amountDifferenceLimit: "5", feeMaxAmount: "50" }),
  EUR: Object.freeze({ amountDifferenceLimit: "5", feeMaxAmount: "50" }),
  JPY: Object.freeze({ amountDifferenceLimit: "500", feeMaxAmount: "5000" }),
  KWD: Object.freeze({ amountDifferenceLimit: "1.5", feeMaxAmount: "15" }),
});

function toMinorUnits(decimal: string, table: CurrencyTable, currency: CurrencyCode): bigint | undefined {
  const scale = table.scaleOf(currency);
  if (!scale.ok) return undefined;
  const parsed = parseDecimalString(decimal, scale.value);
  return parsed.ok ? parsed.value : undefined;
}

/**
 * Builds a fresh default Rule_Config (Requirement 6.12) for the given Currency_Table:
 * Date_Tolerance_Days 3, R3 auto-accept false, Max_Candidates_Per_Movement 20,
 * Amount_Difference_Limit_Bps unset, the default Fee_Keywords, all rules enabled,
 * group matching off, and the per-currency limits converted at the table's Scale.
 *
 * Only currencies present in the table get a limit. A default that cannot be
 * expressed at the table's Scale (for example KWD 1.5 with a Scale 0 table) is
 * omitted, so that currency uses 0: no R4 proposals and no Possible_Bank_Fee.
 */
export function createDefaultRuleConfig(table: CurrencyTable = DEFAULT_CURRENCY_TABLE): RuleConfig {
  const amountDifferenceLimit: Record<CurrencyCode, bigint> = {};
  const feeMaxAmount: Record<CurrencyCode, bigint> = {};
  for (const currency of Object.keys(DEFAULT_CURRENCY_LIMITS).sort()) {
    const limits = DEFAULT_CURRENCY_LIMITS[currency];
    if (limits === undefined) continue;
    const difference = toMinorUnits(limits.amountDifferenceLimit, table, currency);
    const fee = toMinorUnits(limits.feeMaxAmount, table, currency);
    if (difference !== undefined) amountDifferenceLimit[currency] = difference;
    if (fee !== undefined) feeMaxAmount[currency] = fee;
  }
  return {
    contractVersion: CONTRACT_VERSION,
    version: 1,
    enabledRules: [...RULE_IDS],
    dateToleranceDays: 3,
    amountDifferenceLimit,
    r3AutoAccept: false,
    maxCandidatesPerMovement: 20,
    feeKeywords: [...DEFAULT_FEE_KEYWORDS],
    feeMaxAmount,
    groupMatching: false,
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * Default Rule_Config for the default Currency_Table. Deeply frozen; use
 * `createDefaultRuleConfig` to obtain a mutable copy or one for another table.
 * COP 500000 / 5000000, USD and EUR 500 / 5000, JPY 500 / 5000, KWD 1500 / 15000
 * Minor_Units (Amount_Difference_Limit / Fee_Max_Amount).
 */
export const DEFAULT_RULE_CONFIG: RuleConfig = deepFreeze(createDefaultRuleConfig(DEFAULT_CURRENCY_TABLE));

/** Per-currency maps of a Rule_Config whose keys must exist in the Currency_Table. */
const CURRENCY_KEYED_FIELDS = ["amountDifferenceLimit", "amountDifferenceLimitBps", "feeMaxAmount"] as const;

function compareIssues(a: ValidationIssue, b: ValidationIssue): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/**
 * Checks a Rule_Config against the contract schema and the Currency_Table and
 * returns either a validated copy or the issues with field paths (for the
 * configuration screen, Requirement 11.8).
 *
 * Schema checks cover Requirement 6.13 ranges: Date_Tolerance_Days 0–31,
 * non-negative limits, Amount_Difference_Limit_Bps 0–10,000 and
 * Max_Candidates_Per_Movement 2–100. In addition, every currency key of
 * Amount_Difference_Limit, Amount_Difference_Limit_Bps and Fee_Max_Amount must be
 * in the Currency_Table (`CURRENCY_UNSUPPORTED`). Never throws.
 */
export function checkRuleConfig(config: RuleConfig, table: CurrencyTable): ValidationResult<RuleConfig> {
  let checked: ValidationResult<RuleConfig>;
  try {
    // Encode to the JSON form, then validate it, so the in-memory (bigint) value
    // goes through the same checks as an HTTP payload.
    const encoded = encodeContract(RuleConfigSchema, config);
    checked = encoded.ok ? validate(RuleConfigSchema, encoded.value) : encoded;
  } catch {
    // Only reachable when a caller bypasses the type system with a malformed value.
    return { ok: false, issues: [{ path: "", code: "INVALID_VALUE", message: "Rule_Config is malformed" }] };
  }
  if (!checked.ok) return checked;

  const issues: ValidationIssue[] = [];
  for (const field of CURRENCY_KEYED_FIELDS) {
    // Read the caller's own keys: encoding drops an own `__proto__` key, which
    // must be reported instead of disappearing from the validated copy.
    const record = config[field];
    if (record === undefined) continue;
    for (const currency of Object.keys(record)) {
      if (!table.has(currency)) {
        issues.push({
          path: `${field}.${currency}`,
          code: "CURRENCY_UNSUPPORTED",
          message: `Currency ${currency} is not in the Currency_Table`,
        });
      }
    }
  }
  return issues.length > 0 ? { ok: false, issues: issues.sort(compareIssues) } : checked;
}

/**
 * Engine guard (Requirement 6.13): a validated copy of the Rule_Config, or
 * `RULE_CONFIG_INVALID` when any check of `checkRuleConfig` fails.
 */
export function validateRuleConfig(config: RuleConfig, table: CurrencyTable): Result<RuleConfig, RuleConfigErrorCode> {
  const checked = checkRuleConfig(config, table);
  return checked.ok ? ok(checked.value) : err("RULE_CONFIG_INVALID");
}

function ownValue<V>(record: Readonly<Record<string, V>> | undefined, currency: CurrencyCode): V | undefined {
  // Own keys only, so prototype names such as `constructor` never resolve to a value.
  return record !== undefined && Object.hasOwn(record, currency) ? record[currency] : undefined;
}

/** Amount_Difference_Limit of a currency in Minor_Units; 0 when not configured (no R4 proposals). */
export function amountDifferenceLimitOf(config: RuleConfig, currency: CurrencyCode): bigint {
  return ownValue(config.amountDifferenceLimit, currency) ?? 0n;
}

/** Fee_Max_Amount of a currency in Minor_Units; 0 when not configured (no Possible_Bank_Fee). */
export function feeMaxAmountOf(config: RuleConfig, currency: CurrencyCode): bigint {
  return ownValue(config.feeMaxAmount, currency) ?? 0n;
}

/** Amount_Difference_Limit_Bps of a currency, or `undefined` when unset (no basis-point check). */
export function amountDifferenceLimitBpsOf(config: RuleConfig, currency: CurrencyCode): number | undefined {
  return ownValue(config.amountDifferenceLimitBps, currency);
}
