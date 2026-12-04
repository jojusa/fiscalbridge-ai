// Public entry point of @fiscalbridge/reconciliation-core.
export const PACKAGE_NAME = "@fiscalbridge/reconciliation-core";

export {
  DEFAULT_CURRENCY_LIMITS,
  DEFAULT_FEE_KEYWORDS,
  DEFAULT_RULE_CONFIG,
  amountDifferenceLimitBpsOf,
  amountDifferenceLimitOf,
  checkRuleConfig,
  createDefaultRuleConfig,
  feeMaxAmountOf,
  validateRuleConfig,
  type RuleConfigErrorCode,
} from "./config.js";

export { checkUniqueMovementIds, type DuplicateMovementIdErrorCode } from "./input-guards.js";

export {
  ENGINE_VERSION,
  reconcile,
  type EngineErrorCode,
  type MovementInvalidErrorCode,
  type ReconcileOptions,
} from "./reconcile.js";

export {
  computeSummary,
  deriveMovementStatus,
  reconciliationRate,
  type SummaryErrorCode,
} from "./status.js";

export {
  applyDecision,
  type DecisionOutcome,
  type MatchTransition,
  type MatchTransitionCause,
  type RunMovements,
  type TransitionDecision,
  type TransitionDecisionKind,
  type TransitionErrorCode,
} from "./transitions.js";
