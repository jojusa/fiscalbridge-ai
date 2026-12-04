import type { LlmRequest, LlmResponse } from "@fiscalbridge/financial-contracts";

/*
 * LLM_Provider Port (Requirements 1.8, 10.2, design §3.5).
 *
 * The AI_Explainer reaches a generative model only through this interface.
 * Implementations: the Mock_LLM_Provider in this package (tests and AI_Mode
 * `simulated`) and the OpenAI_Compatible_Adapter in server-only code of
 * apps/web, selected by the Web_App composition root. The Port is typed only
 * with Contracts_Package types (`LlmRequest`, `LlmResponse`) and TypeScript
 * built-ins; it names no vendor, endpoint or credential.
 *
 * Failure channel: `complete` rejects when the provider fails. A provider
 * rejects with `LlmProviderError` (`PROVIDER_ERROR`, or `PROVIDER_ABORTED`
 * after the caller's abort signal fires). The AI_Explainer maps any rejection
 * to the deterministic Explanation with Fallback_Reason_Code PROVIDER_ERROR,
 * and its own timeout (it aborts the call) to PROVIDER_TIMEOUT
 * (Requirement 10.7). A resolved response is raw model text and is untrusted
 * until the Explanation validator accepts it. Error messages carry only the
 * code, never prompt or response text (Requirement 16.2).
 */

/**
 * The part of the standard `AbortSignal` the Port relies on, declared
 * structurally so this package needs no DOM or Node.js type library. A real
 * `AbortSignal` satisfies it.
 */
export interface LlmAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface LlmCallOptions {
  /** Aborts the call; the provider then rejects with `PROVIDER_ABORTED`. */
  readonly signal?: LlmAbortSignal;
}

export interface LlmProvider {
  /** Provider identifier, part of the Explanation cache key (Requirement 10.10). */
  readonly id: string;
  /** Model identifier, part of the Explanation cache key (Requirement 10.10). */
  readonly model: string;
  complete(request: LlmRequest, options?: LlmCallOptions): Promise<LlmResponse>;
}

export type LlmProviderErrorCode = "PROVIDER_ERROR" | "PROVIDER_ABORTED";

/** Rejection value of `LlmProvider.complete`. The message is the code only. */
export class LlmProviderError extends Error {
  readonly code: LlmProviderErrorCode;

  constructor(code: LlmProviderErrorCode) {
    super(code);
    this.name = "LlmProviderError";
    this.code = code;
  }
}

export function isLlmProviderError(value: unknown): value is LlmProviderError {
  return value instanceof LlmProviderError;
}
