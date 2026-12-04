import type { IdGeneratorPort } from "../ports.js";

const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const COUNTER_DIGITS = 12;

/**
 * Deterministic `IdGeneratorPort` for tests and examples (Requirement 15.5).
 *
 * Session and record IDs come from two independent counters starting at 1:
 * `<prefix>-session-000000000001`, `<prefix>-record-000000000001`, ...
 * With any valid prefix (1-32 letters, digits, `_` or `-`, starting with a letter
 * or digit) session IDs satisfy `DemoSessionIdSchema` and record IDs satisfy the
 * contracts identifier grammar. These IDs are predictable and must never be used
 * outside tests and examples.
 *
 * An invalid prefix is a programmer error in test code and throws `RangeError`.
 */
export class SequentialIdGenerator implements IdGeneratorPort {
  readonly #prefix: string;
  #sessionCount = 0;
  #recordCount = 0;

  constructor(prefix = "test") {
    if (!PREFIX_PATTERN.test(prefix)) {
      throw new RangeError("SequentialIdGenerator: prefix must be 1-32 letters, digits, '_' or '-', starting with a letter or digit");
    }
    this.#prefix = prefix;
  }

  sessionId(): string {
    this.#sessionCount += 1;
    return `${this.#prefix}-session-${String(this.#sessionCount).padStart(COUNTER_DIGITS, "0")}`;
  }

  recordId(): string {
    this.#recordCount += 1;
    return `${this.#prefix}-record-${String(this.#recordCount).padStart(COUNTER_DIGITS, "0")}`;
  }
}
