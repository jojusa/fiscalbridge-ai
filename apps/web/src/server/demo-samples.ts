import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { MovementSource } from "@fiscalbridge/financial-contracts";

/*
 * The committed synthetic sample files `public/samples/bank.csv` and `public/samples/ledger.csv`
 * (written by the Demo_Generator). "Try instant demo" imports them, and the real-AI data policy
 * recognizes a run as synthetic by their content hash, so both read the same fixed paths through
 * this module. Nothing in a request names a file (Requirement 17.7).
 */

/** Sample directories relative to the working directory: `next start` runs in apps/web, tests at the repository root. */
const SAMPLE_DIRECTORIES: readonly (readonly string[])[] = [
  ["public", "samples"],
  ["apps", "web", "public", "samples"],
];

/** The bytes of the committed sample file for `source`, or undefined when it is missing or unreadable. */
export async function readDemoSampleBytes(source: MovementSource): Promise<Uint8Array | undefined> {
  for (const directory of SAMPLE_DIRECTORIES) {
    try {
      return new Uint8Array(await readFile(path.join(process.cwd(), ...directory, `${source}.csv`)));
    } catch {
      // Try the next fixed location.
    }
  }
  return undefined;
}
