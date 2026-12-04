# @fiscalbridge/anomaly-analysis

Explanations of reconciliation Anomalies. The deterministic engine decides; this package only explains. An Explanation is a read-only annotation built from, and validated against, the Reconciliation_Result. It never changes a Match_Status, an amount or a movement.

> Demo with synthetic data. Not production financial software.

Depends only on `@fiscalbridge/financial-contracts`. No Node.js built-in module, no Next.js, React, database driver or ORM, and no LLM SDK or endpoint URL: a model is reached only through the `LlmProvider` port, which the composition root implements (the OpenAI_Compatible_Adapter lives in `apps/web` server code). Real AI stays disabled until the owner authorizes provider, model, key and budget.

## Modes

| Explanation_Source | How it is produced |
|---|---|
| `Deterministic` | `explainDeterministic(anomaly, result)`: verified facts read from the Evidence, fixed hypotheses, no model. Default and fallback. |
| `Simulated_AI` | `createAiExplainer` with `createMockLlmProvider()`, a local stub with scripted behaviours (valid answer, invented rule, citation outside the Evidence, invalid Review_Action, timeout, …). Labelled "Simulated AI" in the UI. |
| `AI` | `createAiExplainer` with a real `LlmProvider`. Disabled in this repository. |

## Public API

The only entry point is the package root. Deep imports are not supported.

| Group | Exports | Purpose |
|---|---|---|
| Deterministic | `explainDeterministic`, `DETERMINISTIC_UNCERTAINTY` | Explanation from the Evidence only. |
| AI_Explainer | `createAiExplainer(options)`, `AiExplainer`, `AiExplainerOptions`, `AiExplainOutcome`, `AiExplainOutcomeCode`, `ExplanationCachePort`, `ProviderCallQuotaPort`, `AiTimerPort`, `DEFAULT_AI_TIMEOUT_MS`, `MAX_AI_TIMEOUT_MS`, `DEFAULT_SESSION_PROVIDER_CALLS`, `DEFAULT_MAX_INPUT_TOKENS`, `MAX_AI_INPUT_TOKENS`, `AiExplainContext`, `estimateInputTokens`, `estimateRequestTokens` | Data policy, cache lookup, input budget, global limits, per-session call quota, timeout, provider call, validation and fallback. For a real provider (source `AI`) the caller must pass `{ syntheticDataAuthorized: true }`; anything else keeps the data local with `AI_DATA_NOT_AUTHORIZED`. A prompt over `maxInputTokens` (default 3,000) gets `AI_INPUT_TOO_LARGE` and no call. Every rejected answer falls back to the deterministic Explanation with a Fallback_Reason_Code. |
| Global limits | `createGlobalAiLimiter(limits, clock)`, `GlobalAiLimits`, `GlobalAiLimiter`, `AiClockPort` | Process-wide calls per minute, concurrency, daily calls and daily tokens for real providers. |
| Validation | `validateExplanation`, `EXPLANATION_REJECTION_CODES`, `ExplanationStamp` | Schema, citations, Review_Actions, evidence fields and amounts checked against the result. |
| Prompt | `buildExplanationPrompt`, `explanationSystemPrompt`, `PROMPT_VERSION`, `truncateImportedText`, `neutralizeUntrustedText`, `UNTRUSTED_DATA_OPEN`, `UNTRUSTED_DATA_CLOSE`, `MAX_IMPORTED_TEXT_LENGTH`, … | Imported text is truncated to 200 characters and wrapped in untrusted-data delimiters before it reaches a model. |
| LLM port | `LlmProvider`, `LlmCallOptions`, `LlmAbortSignal`, `LlmProviderError`, `isLlmProviderError`, `LlmProviderErrorCode` | Provider-neutral port typed with Contracts types only. |
| Mock provider | `createMockLlmProvider(options?)`, `MockLlmBehavior`, `MOCK_*` | Local stub for the simulated mode and tests. Opens no network connection. |
| Response schema | `EXPLANATION_RESPONSE_JSON_SCHEMA`, `EXPLANATION_RESPONSE_SCHEMA_NAME` | Strict Structured Outputs schema of the model response for `PROMPT_VERSION`. A request aid: the validator still checks every answer. |
| Evidence reader | `EVIDENCE_FACT_FIELDS`, `MOVEMENT_FACT_FIELDS`, `MAX_FACT_TEXT_LENGTH` | Fields an Explanation may cite. |
| Package | `PACKAGE_NAME` | `"@fiscalbridge/anomaly-analysis"`. |

## Usage

`examples/src/explain-anomalies.ts` (runnable with `npm run examples:run`) explains every anomaly of the synthetic demo deterministically, runs the Simulated AI path with in-memory cache and quota ports, shows a rejected answer falling back to the deterministic Explanation, and checks that the Reconciliation_Result is byte-for-byte unchanged afterwards. Core of it:

```ts
import { createAiExplainer, createMockLlmProvider, explainDeterministic } from "@fiscalbridge/anomaly-analysis";

const explanation = explainDeterministic(anomaly, result);   // source "Deterministic"

const explainer = createAiExplainer({
  provider: createMockLlmProvider({ behavior: { kind: "valid" } }),
  source: "Simulated_AI",
  clock,            // { nowUtc(): string }
  timer,            // AiTimerPort
  cache,            // ExplanationCachePort
  quota,            // ProviderCallQuotaPort
});
if (explainer.ok) {
  const outcome = await explainer.value.explainWithOutcome(sessionId, anomaly, result);
  // outcome.code "AI_ACCEPTED", then "CACHE_HIT" on the next call; a rejected answer
  // returns the deterministic Explanation with explanation.fallbackReason set.
}
```

## License

Apache License 2.0. See the repository `LICENSE` file.
