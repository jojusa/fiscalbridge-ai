import {
  CONTRACT_VERSION,
  DEFAULT_CURRENCY_TABLE,
  err,
  ok,
  type Anomaly,
  type BankMovement,
  type CurrencyTable,
  type LedgerMovement,
  type Movement,
  type ReconciliationResult,
  type Result,
  type RuleConfig,
} from "@fiscalbridge/financial-contracts";
import { classifyUnmatched } from "./classify.js";
import { validateRuleConfig, type RuleConfigErrorCode } from "./config.js";
import { checkUniqueMovementIds, type DuplicateMovementIdErrorCode } from "./input-guards.js";
import { buildCandidateIndexes } from "./indexes.js";
import { detectPrepassAnomalies } from "./prepass.js";
import { applyRules } from "./rules.js";
import { computeSummary, deriveMovementStatus } from "./status.js";

/** Version of the Reconciliation_Engine recorded in every Reconciliation_Result (Req 6.15). */
export const ENGINE_VERSION = 1 as const;

/**
 * Error code for a movement the engine cannot reconcile safely: its date is not
 * a real `YYYY-MM-DD` calendar day, its Currency_Code is not in the
 * Currency_Table, its Scale differs from the table's Scale for that currency
 * (Req 4.6), or its Direction disagrees with the sign of a non-zero
 * Signed_Amount. Contract-validated movements from the Importer never trigger it.
 */
export type MovementInvalidErrorCode = "MOVEMENT_INVALID";

/** Every error code `reconcile` can return. */
export type EngineErrorCode = RuleConfigErrorCode | DuplicateMovementIdErrorCode | MovementInvalidErrorCode;

/** Options of `reconcile`. */
export interface ReconcileOptions {
  /** Process Currency_Table; defaults to `DEFAULT_CURRENCY_TABLE`. */
  readonly currencyTable?: CurrencyTable;
}

function movementConsistent(m: Movement, table: CurrencyTable): boolean {
  const scale = table.scaleOf(m.signedAmount.currency);
  if (!scale.ok || scale.value !== m.signedAmount.scale) return false;
  const minor = m.signedAmount.minorUnits;
  if (minor > 0n && m.direction !== "Inflow") return false;
  if (minor < 0n && m.direction !== "Outflow") return false;
  return true;
}

function checkMovements(
  bank: readonly Movement[],
  ledger: readonly Movement[],
  table: CurrencyTable,
): Result<undefined, MovementInvalidErrorCode> {
  for (const side of [bank, ledger]) {
    for (const m of side) if (!movementConsistent(m, table)) return err("MOVEMENT_INVALID");
  }
  return ok(undefined);
}

function compareAnomalyIds(a: Anomaly, b: Anomaly): number {
  return a.anomalyId < b.anomalyId ? -1 : a.anomalyId > b.anomalyId ? 1 : 0;
}

/**
 * The Reconciliation_Engine (design §3.3, Requirement 6): a pure, deterministic
 * function of the bank movements, the ledger movements and the Rule_Config.
 *
 * Steps, each returning its error code and no result on failure:
 *  1. `validateRuleConfig` against the Currency_Table → `RULE_CONFIG_INVALID`;
 *  2. `checkUniqueMovementIds` → `DUPLICATE_MOVEMENT_ID`;
 *  3. movement consistency (currency in the table with its Scale, Direction
 *     agreeing with the sign) and candidate index construction (real calendar
 *     dates) → `MOVEMENT_INVALID`;
 *  4. pre-pass anomalies (Potential_Duplicate, Reference_Collision, Currency_Mismatch);
 *  5. rules R1 → R4 (Matches, Ambiguous_Match, Amount_Difference);
 *  6. classification of movements without a Match (Possible_Bank_Fee, Unmatched_*);
 *  7. Movement_Status per input movement and per-currency summary totals.
 *
 * Matches and anomalies are sorted by ID and `movementStatus` keys by
 * Movement_ID, so the output does not depend on input order. Every input
 * Movement_ID gets exactly one Movement_Status. Amounts stay bigint throughout.
 */
export function reconcile(
  bank: readonly BankMovement[],
  ledger: readonly LedgerMovement[],
  config: RuleConfig,
  options: ReconcileOptions = {},
): Result<ReconciliationResult, EngineErrorCode> {
  const table = options.currencyTable ?? DEFAULT_CURRENCY_TABLE;

  const checkedConfig = validateRuleConfig(config, table);
  if (!checkedConfig.ok) return checkedConfig;
  const rules = checkedConfig.value;

  const unique = checkUniqueMovementIds(bank, ledger);
  if (!unique.ok) return unique;

  const consistent = checkMovements(bank, ledger, table);
  if (!consistent.ok) return consistent;
  const indexes = buildCandidateIndexes(bank, ledger);
  if (!indexes.ok) return err("MOVEMENT_INVALID");

  const prepass = detectPrepassAnomalies(indexes.value, rules.maxCandidatesPerMovement);
  const outcome = applyRules(indexes.value, prepass, rules);
  const classified = classifyUnmatched(indexes.value, outcome.claimedMovementIds, rules);

  const matches = [...outcome.matches];
  const anomalies = [...prepass.anomalies, ...outcome.anomalies, ...classified].sort(compareAnomalyIds);
  const movementIds = [...bank, ...ledger].map((m) => m.movementId);
  const movementStatus = deriveMovementStatus(movementIds, matches);

  const summary = computeSummary(bank, ledger, movementStatus, anomalies);
  // Unreachable: step 3 guarantees one Scale per currency.
  if (!summary.ok) return err("MOVEMENT_INVALID");

  return ok({
    contractVersion: CONTRACT_VERSION,
    engineVersion: ENGINE_VERSION,
    ruleConfigVersion: rules.version,
    matches,
    anomalies,
    movementStatus,
    summaryByCurrency: summary.value,
  });
}
