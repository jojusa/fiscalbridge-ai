// Public entry point of @fiscalbridge/reconciliation-persistence.
// The shared adapter contract suite lives in test/contract/ (test-only, not exported);
// the PostgreSQL_Adapter is P1.
export const PACKAGE_NAME = "@fiscalbridge/reconciliation-persistence";

export {
  DEFAULT_CAPACITY_LIMITS,
  DEFAULT_MAX_STORED_BYTES,
  createInMemoryAdapter,
  estimateBytes,
  resolveCapacityLimits,
  type CapacityLimits,
  type CapacityUsage,
  type InMemoryAdapter,
  type InMemoryAdapterOptions,
} from "./in-memory/index.js";
