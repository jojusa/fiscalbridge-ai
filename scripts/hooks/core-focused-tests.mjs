#!/usr/bin/env node
// Runner of the Kiro hook `.kiro/hooks/core-focused-tests.json` (task 14.7).
//
// The hook fires after a file under packages/financial-contracts/src or
// packages/reconciliation-core/src is saved. This script runs the unit and property tests of the
// package that was saved, not of the whole repository, so the check stays short (about 15 to 25
// seconds) and the two packages are not tested together when only one changed.
//
// It only reads and runs tests. It writes no file, so it cannot trigger the hook again. The hook
// passes a JSON description of the event on stdin; the script does not depend on its exact shape,
// it looks for the package paths in the text. When no package can be found (an event without a
// file name), it tests both packages rather than nothing.
//
// Exit code: the one of vitest (0 when the tests pass).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, isEntryPoint } from "../lib/common.mjs";

/** The two packages that must stay pure (financial invariant 2), in a fixed order. */
export const CORE_PACKAGES = Object.freeze(["financial-contracts", "reconciliation-core"]);

/** The vitest CLI file. The package does not export it, so it is found by path, as the other scripts find tsc. */
export const VITEST_ENTRY = join(REPO_ROOT, "node_modules", "vitest", "vitest.mjs");
const SOURCE_PATH = new RegExp(`packages/(${CORE_PACKAGES.join("|")})/src/`, "g");

/**
 * Package folders to test for the event text `input`. JSON escapes the backslashes of a Windows
 * path, so runs of backslashes are read as one separator first.
 */
export function testTargets(input) {
  const text = String(input).replace(/\\+/g, "/");
  const found = new Set([...text.matchAll(SOURCE_PATH)].map((match) => match[1]));
  const names = found.size === 0 ? CORE_PACKAGES : CORE_PACKAGES.filter((name) => found.has(name));
  return names.map((name) => `packages/${name}`);
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    // No stdin (run by hand from a terminal): test both packages.
    return "";
  }
}

export function main() {
  const targets = testTargets(readStdin());
  const vitest = VITEST_ENTRY;
  if (!existsSync(vitest)) {
    console.error("core-focused-tests: vitest is not installed (run npm ci first)");
    return 1;
  }
  console.log(`core-focused-tests: unit and property tests of ${targets.join(", ")}`);
  const run = spawnSync(process.execPath, [vitest, "run", "--project", "unit", "--project", "prop", ...targets], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  return run.status ?? 1;
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main();
}
