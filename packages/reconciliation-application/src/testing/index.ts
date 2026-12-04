/**
 * Deterministic Port implementations for tests and examples (Requirement 15.5).
 *
 * Exposed as the `testing` namespace of the package entry point, because each
 * domain package has a single `"."` export and deep imports are not allowed.
 * Production code (the `apps/web` composition root) must not use them.
 */
export { FixedClock, type ClockAdvance } from "./fixed-clock.js";
export { SequentialIdGenerator } from "./sequential-id-generator.js";
