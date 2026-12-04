/**
 * Shared fast-check configuration for every property test in the repository.
 *
 * - `numRuns` is never below MIN_NUM_RUNS (100).
 * - The seed comes from the `FC_SEED` environment variable, falling back to a
 *   fixed default so runs are reproducible.
 * - On failure, the thrown error names the seed and the counterexample path so
 *   the exact failing case can be replayed (`FC_SEED=<seed>` plus `path`).
 *
 * Usage: `fc.assert(fc.property(arb, predicate), fcConfig)`.
 * Overrides keep the guarantees: `fc.assert(p, { ...fcConfig, numRuns: 500 })`.
 */
import fc from "fast-check";

export const MIN_NUM_RUNS = 100;
export const DEFAULT_FC_SEED = 20_260_101;

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

/**
 * Parses an `FC_SEED` value. Unset or blank falls back to DEFAULT_FC_SEED.
 * Anything other than a 32-bit integer throws, so a typo never silently
 * produces a different, unreproducible run.
 */
export function resolveSeed(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_FC_SEED;
  }
  const text = raw.trim();
  if (!/^-?\d{1,10}$/.test(text)) {
    throw new Error(`FC_SEED must be a 32-bit integer, received "${raw}"`);
  }
  const seed = Number(text);
  if (seed < INT32_MIN || seed > INT32_MAX) {
    throw new Error(`FC_SEED must be a 32-bit integer, received "${raw}"`);
  }
  return seed;
}

/** Builds the replay hint included in every failure message. */
export function replayHint(seed: number, path: string | null): string {
  return `fast-check property failed. Replay with FC_SEED=${String(seed)} and path "${path ?? ""}" ` +
    `(fc.assert(property, { ...fcConfig, seed: ${String(seed)}, path: "${path ?? ""}" })).`;
}

/** Plugin replacing the default failure report with one that leads with seed and path. */
export const seedAndPathReporter: fc.UniversalPlugin = () => ({
  onAllRunsComplete: (runDetails) => {
    if (runDetails.failed) {
      const details = fc.defaultReportMessage(runDetails) ?? "";
      throw new Error(`${replayHint(runDetails.seed, runDetails.counterexamplePath)}\n${details}`);
    }
  },
});

export interface FcConfig {
  readonly seed: number;
  readonly numRuns: number;
  readonly plugins: fc.UniversalPlugin[];
}

export function createFcConfig(env: Readonly<Record<string, string | undefined>>): FcConfig {
  return {
    seed: resolveSeed(env["FC_SEED"]),
    numRuns: MIN_NUM_RUNS,
    plugins: [seedAndPathReporter],
  };
}

export const fcConfig: FcConfig = createFcConfig(process.env);
