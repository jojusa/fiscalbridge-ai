// Seeded pseudo-random number generator for the Demo_Generator (Requirement 12.1).
//
// mulberry32: a small 32-bit generator with a fixed, documented algorithm, so
// the same seed yields the same sequence on every platform and Node.js version.
// It is NOT cryptographic and is used only to pick synthetic demo values.
// No Math.random, no clock: the seed is the only source of variation.

/** Largest accepted seed (unsigned 32-bit). */
export const MAX_SEED = 0xffffffff;

/**
 * Returns a function producing the next unsigned 32-bit integer of the
 * mulberry32 sequence for `seed` (an integer 0..2^32-1).
 */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return function nextUint32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** Convenience wrapper with integer, bigint and list helpers. */
export class SeededRandom {
  constructor(seed) {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
      throw new Error(`seed must be an integer from 0 to ${String(MAX_SEED)}`);
    }
    this.nextUint32 = mulberry32(seed);
  }

  /** Integer in [min, max] (inclusive). Small ranges only (span below 2^32). */
  int(min, max) {
    const span = max - min + 1;
    return min + (this.nextUint32() % span);
  }

  /**
   * bigint in [min, max] (inclusive), drawn from 64 random bits. Amounts are
   * produced only through this method, so they never pass through a JavaScript number.
   */
  bigint(min, max) {
    const span = max - min + 1n;
    const raw = (BigInt(this.nextUint32()) << 32n) | BigInt(this.nextUint32());
    return min + (raw % span);
  }

  /** One element of a non-empty list. */
  pick(list) {
    return list[this.int(0, list.length - 1)];
  }

  /** Random boolean. */
  bool() {
    return (this.nextUint32() & 1) === 1;
  }
}
