/**
 * Process-wide Capacity_Limits of the In_Memory_Adapter (Requirements 14.9,
 * 15.7; financial invariant 9). Exceeding one is reported as `CAPACITY_EXCEEDED`
 * and leaves all stored data unchanged.
 */
export interface CapacityLimits {
  /** Most Demo_Sessions stored at once (Max_Active_Sessions). Default 100. */
  readonly maxActiveSessions: number;
  /**
   * Most movements stored across all sessions (Max_Stored_Movements). Default
   * 500,000. Counts the movements of every stored Import_Result and of the two
   * Import_Result copies held by every Reconciliation_Run.
   */
  readonly maxStoredMovements: number;
  /**
   * Most stored bytes across all sessions, measured as the UTF-8 size of the
   * JSON form of every stored record (see `estimateBytes`). Default 256 MiB.
   */
  readonly maxStoredBytes: number;
  /**
   * Most deletion Audit_Log records kept for erased sessions (retention bound).
   * Erasing a session leaves exactly one record under its ID (Requirements 14.5,
   * 14.6); once more than this many erased sessions have such a record, the
   * oldest are dropped (a retention-driven deletion, Requirement 16.3). Records
   * of live sessions are never dropped by this bound. Default 1,000, at least 1.
   */
  readonly maxRetainedDeletionRecords: number;
  /**
   * Most Audit_Log records one live session may hold (Requirement 16.4). Default
   * 2,000, at least 1. A write that would exceed it is refused with
   * `SESSION_LIMIT_EXCEEDED` before anything else is stored, and no earlier
   * record is dropped.
   */
  readonly maxAuditRecordsPerSession: number;
  /**
   * Most Audit_Log records stored across all sessions (Requirement 16.4). Default
   * 50,000, at least 1. A write that would exceed it is refused with
   * `CAPACITY_EXCEEDED`. Deletion records are exempt (see `maxRetainedDeletionRecords`).
   */
  readonly maxStoredAuditRecords: number;
}

/** 256 MiB of JSON-sized data; the heap representation is several times larger. */
export const DEFAULT_MAX_STORED_BYTES = 256 * 1024 * 1024;

export const DEFAULT_CAPACITY_LIMITS: CapacityLimits = Object.freeze({
  maxActiveSessions: 100,
  maxStoredMovements: 500_000,
  maxStoredBytes: DEFAULT_MAX_STORED_BYTES,
  maxRetainedDeletionRecords: 1000,
  maxAuditRecordsPerSession: 2000,
  maxStoredAuditRecords: 50_000,
});

/** Current consumption, for diagnostics and tests. */
export interface CapacityUsage {
  readonly activeSessions: number;
  readonly storedMovements: number;
  readonly storedBytes: number;
  /** Deletion Audit_Log records currently kept for erased sessions (at most `maxRetainedDeletionRecords`). */
  readonly retainedDeletionRecords: number;
  /** Audit_Log records stored across all sessions, deletion records included. */
  readonly storedAuditRecords: number;
  /** Audit_Log records refused for lack of room since the adapter was created (never reset). */
  readonly refusedAuditRecords: number;
}

/**
 * Applies defaults to partial limits. Every value must be a non-negative safe
 * integer; anything else is a configuration error of the composition root and
 * throws `RangeError` at startup (it is not an expected runtime condition).
 */
export function resolveCapacityLimits(overrides: Partial<CapacityLimits> = {}): CapacityLimits {
  const limits: CapacityLimits = {
    maxActiveSessions: overrides.maxActiveSessions ?? DEFAULT_CAPACITY_LIMITS.maxActiveSessions,
    maxStoredMovements: overrides.maxStoredMovements ?? DEFAULT_CAPACITY_LIMITS.maxStoredMovements,
    maxStoredBytes: overrides.maxStoredBytes ?? DEFAULT_CAPACITY_LIMITS.maxStoredBytes,
    maxRetainedDeletionRecords: overrides.maxRetainedDeletionRecords ?? DEFAULT_CAPACITY_LIMITS.maxRetainedDeletionRecords,
    maxAuditRecordsPerSession: overrides.maxAuditRecordsPerSession ?? DEFAULT_CAPACITY_LIMITS.maxAuditRecordsPerSession,
    maxStoredAuditRecords: overrides.maxStoredAuditRecords ?? DEFAULT_CAPACITY_LIMITS.maxStoredAuditRecords,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`In_Memory_Adapter: ${name} must be a non-negative safe integer`);
    }
  }
  // The deletion record just appended must stay readable, and a limit of 0 would refuse every audited operation.
  for (const name of ["maxRetainedDeletionRecords", "maxAuditRecordsPerSession", "maxStoredAuditRecords"] as const) {
    if (limits[name] < 1) throw new RangeError(`In_Memory_Adapter: ${name} must be at least 1`);
  }
  return Object.freeze(limits);
}
