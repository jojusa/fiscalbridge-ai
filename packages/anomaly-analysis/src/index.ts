// Public entry point of @fiscalbridge/anomaly-analysis.
export const PACKAGE_NAME = "@fiscalbridge/anomaly-analysis";

export {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_MAX_INPUT_TOKENS,
  DEFAULT_SESSION_PROVIDER_CALLS,
  MAX_AI_INPUT_TOKENS,
  MAX_AI_TIMEOUT_MS,
  createAiExplainer,
  estimateInputTokens,
  estimateRequestTokens,
  type AiExplainContext,
  type AiExplainOutcome,
  type AiExplainOutcomeCode,
  type AiExplainer,
  type AiExplainerConfigErrorCode,
  type AiExplainerOptions,
  type AiExplanationSource,
  type AiTimerPort,
  type ExplanationCachePort,
  type ProviderCallQuotaErrorCode,
  type ProviderCallQuotaPort,
} from "./ai-explainer.js";

export {
  createGlobalAiLimiter,
  type AiClockPort,
  type GlobalAiLimiter,
  type GlobalAiLimits,
  type GlobalAiLimitsErrorCode,
  type GlobalAiReservation,
  type GlobalAiUsage,
} from "./global-ai-limits.js";

export { DETERMINISTIC_UNCERTAINTY, explainDeterministic } from "./deterministic.js";

export {
  EXPLANATION_REJECTION_CODES,
  validateExplanation,
  explanationRejectionDetail,
  type ExplanationRejectionCode,
  type ExplanationStamp,
} from "./validate-explanation.js";

export {
  EVIDENCE_FACT_FIELDS,
  MAX_FACT_TEXT_LENGTH,
  MOVEMENT_FACT_FIELDS,
  type EvidenceFactField,
  type MovementFactField,
} from "./evidence-reader.js";

export {
  LlmProviderError,
  isLlmProviderError,
  type LlmAbortSignal,
  type LlmCallOptions,
  type LlmProvider,
  type LlmProviderErrorCode,
} from "./llm-port.js";

export {
  CONTEXT_CLOSE,
  CONTEXT_OPEN,
  DEFAULT_MAX_OUTPUT_TOKENS,
  IMPORTED_TEXT_FIELDS,
  MAX_IMPORTED_TEXT_LENGTH,
  MAX_PROMPT_FIELDS,
  MAX_PROMPT_IMPORTED_TEXTS,
  MAX_PROMPT_MOVEMENTS,
  PROMPT_VERSION,
  UNTRUSTED_DATA_CLOSE,
  UNTRUSTED_DATA_OPEN,
  buildExplanationPrompt,
  explanationSystemPrompt,
  neutralizeUntrustedText,
  truncateImportedText,
  type ExplanationResponseBody,
  type ImportedTextRef,
  type PromptErrorCode,
  type PromptMovement,
  type PromptOptions,
} from "./prompt.js";

export { EXPLANATION_RESPONSE_JSON_SCHEMA, EXPLANATION_RESPONSE_SCHEMA_NAME } from "./response-schema.js";
export {
  MOCK_HYPOTHESIS_TEXT,
  MOCK_INVALID_REVIEW_ACTION,
  MOCK_INVENTED_RULE_ID,
  MOCK_MODEL_ID,
  MOCK_PROVIDER_ID,
  createMockLlmProvider,
  type MockEvidenceMismatchField,
  type MockLlmBehavior,
  type MockLlmProvider,
  type MockLlmProviderOptions,
} from "./mock-provider.js";
