import {
  err,
  ok,
  type DemoSessionId,
  type ExplanationCacheKey,
  type ExplanationRecord,
  type Result,
} from "@fiscalbridge/financial-contracts";
import type { ExplanationPutErrorCode, ExplanationRepo, ProviderCallReserveErrorCode } from "../src/ports.js";

/**
 * Minimal in-test ExplanationRepo that follows the Port TSDoc: entries and the
 * LLM call counter are keyed by Demo_Session ID, so one session never reads
 * another's cache entry. Not the In_Memory_Adapter, which this package must not
 * import.
 */
export class FakeExplanationRepo implements ExplanationRepo {
  readonly records = new Map<DemoSessionId, Map<string, ExplanationRecord>>();
  readonly callsUsed = new Map<DemoSessionId, number>();

  constructor(private readonly sessions: ReadonlySet<DemoSessionId>) {}

  private static slot(key: ExplanationCacheKey): string {
    return JSON.stringify([key.evidenceHash, key.provider, key.model, key.promptVersion]);
  }

  get(sessionId: DemoSessionId, key: ExplanationCacheKey): Promise<ExplanationRecord | undefined> {
    const record = this.records.get(sessionId)?.get(FakeExplanationRepo.slot(key));
    return Promise.resolve(record === undefined ? undefined : structuredClone(record));
  }

  put(sessionId: DemoSessionId, record: ExplanationRecord): Promise<Result<void, ExplanationPutErrorCode>> {
    if (!this.sessions.has(sessionId)) return Promise.resolve(err("SESSION_NOT_FOUND"));
    const entries = this.records.get(sessionId) ?? new Map<string, ExplanationRecord>();
    entries.set(FakeExplanationRepo.slot(record.key), structuredClone(record));
    this.records.set(sessionId, entries);
    return Promise.resolve(ok(undefined));
  }

  reserveProviderCall(
    sessionId: DemoSessionId,
    maxCallsPerSession: number,
  ): Promise<Result<{ readonly callsUsed: number }, ProviderCallReserveErrorCode>> {
    if (!this.sessions.has(sessionId)) return Promise.resolve(err("SESSION_NOT_FOUND"));
    const used = this.callsUsed.get(sessionId) ?? 0;
    if (used >= maxCallsPerSession) return Promise.resolve(err("AI_QUOTA_EXCEEDED"));
    this.callsUsed.set(sessionId, used + 1);
    return Promise.resolve(ok({ callsUsed: used + 1 }));
  }
}
