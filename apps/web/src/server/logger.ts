import "server-only";

/*
 * Application logger of the Web_App (Requirements 16.1, 16.2; financial
 * invariant 11).
 *
 * Emits one JSON object per line. Only allowlisted fields are written and each
 * value must match a strict shape; anything else is dropped, so free text
 * (API keys, cookie values, file content, prompts, model responses, stack
 * traces, error messages) can never reach the log even if a caller passes it.
 *
 * Allowed fields:
 *   level        "info" | "warn" | "error"
 *   timestamp    ISO 8601 UTC timestamp (filled from the Clock_Port when absent)
 *   actor        Demo_Session ID hash (64 lowercase hex characters)
 *   action       snake_case action name, e.g. `configure_ai`
 *   entityIds    up to 20 identifiers following the contracts identifier grammar
 *   runVersion   non-negative safe integer
 *   outcomeCode  UPPER_SNAKE_CASE outcome or error code
 *   code         UPPER_SNAKE_CASE event code (startup and configuration events)
 */

export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  readonly level?: LogLevel;
  readonly timestamp?: string;
  readonly actor?: string;
  readonly action?: string;
  readonly entityIds?: readonly string[];
  readonly runVersion?: number;
  readonly outcomeCode?: string;
  readonly code?: string;
}

export interface AppLogger {
  /** Writes the allowlisted part of `entry`; other fields and malformed values are dropped. */
  log(entry: LogEntry): void;
}

export interface LoggerOptions {
  /** Current time as an ISO 8601 UTC timestamp. */
  readonly now: () => string;
  /** Line sink; defaults to stdout through `console.log`. */
  readonly write?: (line: string) => void;
}

/** The only fields a log line may contain, in output order. */
export const LOG_FIELDS = ["level", "timestamp", "actor", "action", "entityIds", "runVersion", "outcomeCode", "code"] as const;

const LEVELS: ReadonlySet<string> = new Set<LogLevel>(["info", "warn", "error"]);
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const ACTOR_HASH = /^[0-9a-f]{64}$/;
const ACTION = /^[a-z][a-z0-9_]{0,63}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Same grammar as IDENTIFIER_PATTERN of @fiscalbridge/financial-contracts. */
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_ENTITY_IDS = 20;

function stringMatching(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/**
 * The allowlisted, shape-checked fields of `entry` (without timestamp
 * defaulting). Exported for tests; `log` uses it for every line.
 */
export function sanitizeLogEntry(entry: unknown): Record<string, unknown> {
  if (typeof entry !== "object" || entry === null) return {};
  const source = entry as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  const level = source.level;
  if (typeof level === "string" && LEVELS.has(level)) out.level = level;
  const timestamp = stringMatching(source.timestamp, UTC_TIMESTAMP);
  if (timestamp !== undefined) out.timestamp = timestamp;
  const actor = stringMatching(source.actor, ACTOR_HASH);
  if (actor !== undefined) out.actor = actor;
  const action = stringMatching(source.action, ACTION);
  if (action !== undefined) out.action = action;
  const entityIds = source.entityIds;
  if (Array.isArray(entityIds) && entityIds.length <= MAX_ENTITY_IDS) {
    const ids = entityIds.filter((id): id is string => typeof id === "string" && ENTITY_ID.test(id));
    if (ids.length === entityIds.length) out.entityIds = ids;
  }
  const runVersion = source.runVersion;
  if (typeof runVersion === "number" && Number.isSafeInteger(runVersion) && runVersion >= 0) out.runVersion = runVersion;
  const outcomeCode = stringMatching(source.outcomeCode, CODE);
  if (outcomeCode !== undefined) out.outcomeCode = outcomeCode;
  const code = stringMatching(source.code, CODE);
  if (code !== undefined) out.code = code;
  return out;
}

/** Creates a structured JSON-lines logger that writes only allowlisted fields. */
export function createLogger(options: LoggerOptions): AppLogger {
  const write =
    options.write ??
    ((line: string): void => {
      console.log(line);
    });
  return Object.freeze({
    log(entry: LogEntry): void {
      const fields = sanitizeLogEntry(entry);
      if (fields.timestamp === undefined) {
        const now = stringMatching(options.now(), UTC_TIMESTAMP);
        if (now !== undefined) fields.timestamp = now;
      }
      if (fields.level === undefined) fields.level = "info";
      const ordered: Record<string, unknown> = {};
      for (const field of LOG_FIELDS) {
        if (fields[field] !== undefined) ordered[field] = fields[field];
      }
      write(JSON.stringify(ordered));
    },
  });
}
