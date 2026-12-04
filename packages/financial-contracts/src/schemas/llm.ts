import { z } from "zod";
import { coded } from "./issue.js";
import { CountSchema } from "./primitives.js";

/*
 * Messages exchanged through the LLM_Provider Port (Requirements 1.8, 10.2).
 *
 * The Port is typed with these contracts so every provider (Mock_LLM_Provider,
 * OpenAI_Compatible_Adapter) and the AI_Explainer agree on one validated shape.
 * The request carries only the prompt text built by anomaly-analysis; the
 * response carries the raw model text, which the Explanation validator checks
 * before any use (Requirement 3.6). Token counts are plain integers, never
 * amounts.
 */

/** Longest system message accepted by the Port. */
export const MAX_LLM_SYSTEM_LENGTH = 16_000;
/** Longest user message accepted by the Port. */
export const MAX_LLM_USER_LENGTH = 64_000;
/** Largest output-token budget a request may ask for. */
export const MAX_LLM_OUTPUT_TOKENS = 8_192;
/** Longest raw response text accepted from a provider. */
export const MAX_LLM_RESPONSE_LENGTH = 65_536;

/** Prompt version: lowercase letters, digits, `.` and `-`, for example `explain-v1`. */
export const PromptVersionSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{0,31}$/, { error: coded("PROMPT_VERSION_INVALID", "Prompt version must be 1-32 lowercase letters, digits, '.' or '-'") });

export const LlmRequestSchema = z.strictObject({
  promptVersion: PromptVersionSchema,
  system: z.string().min(1).max(MAX_LLM_SYSTEM_LENGTH),
  user: z.string().min(1).max(MAX_LLM_USER_LENGTH),
  maxOutputTokens: z.int().min(1).max(MAX_LLM_OUTPUT_TOKENS),
  responseFormat: z.literal("json"),
});
export type LlmRequest = z.infer<typeof LlmRequestSchema>;

export const LlmUsageSchema = z.strictObject({
  inputTokens: CountSchema,
  outputTokens: CountSchema,
});
export type LlmUsage = z.infer<typeof LlmUsageSchema>;

export const LlmResponseSchema = z.strictObject({
  text: z.string().max(MAX_LLM_RESPONSE_LENGTH),
  usage: LlmUsageSchema.optional(),
});
export type LlmResponse = z.infer<typeof LlmResponseSchema>;
