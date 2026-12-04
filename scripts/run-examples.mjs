#!/usr/bin/env node
// npm run examples:run: runs the runnable examples of the domain packages (Requirement 2.3,
// task 14.1). Steps: (1) a static guard that allows only the domain packages (contracts, core,
// importers, anomaly-analysis, application and the in-memory persistence adapter) and three Node
// built-ins, so an example cannot depend on Next.js, apps/web, a PostgreSQL driver or an LLM SDK; (2) compile
// examples/src with `tsc -p examples/tsconfig.json`; (3) run each compiled example, which must
// exit with code 0. Exit codes: 0 all examples passed, 1 failure.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { REPO_ROOT, isEntryPoint, toPosix } from "./lib/common.mjs";

const EXAMPLES_SOURCE = join(REPO_ROOT, "examples", "src");
const EXAMPLES_DIST = join(REPO_ROOT, "examples", "dist");
const EXAMPLES_TSCONFIG = join("examples", "tsconfig.json");
const TYPESCRIPT_COMPILER = join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
const ALLOWED_PACKAGES = new Set([
  "@fiscalbridge/financial-contracts",
  "@fiscalbridge/reconciliation-core",
  "@fiscalbridge/reconciliation-importers",
  "@fiscalbridge/anomaly-analysis",
  "@fiscalbridge/reconciliation-application",
  "@fiscalbridge/reconciliation-persistence",
]);
const ALLOWED_BUILTINS = new Set(["node:fs", "node:path", "node:url"]);
const IMPORT_PATTERNS = [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s+["']([^"']+)["']/g, /\bimport\(\s*["']([^"']+)["']\s*\)/g];

/** Module specifiers in an example source that the guard does not allow. Relative imports are allowed. */
export function findForbiddenImports(source) {
  const forbidden = new Set();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] ?? "";
      const allowed = specifier.startsWith("./") || specifier.startsWith("../") || ALLOWED_PACKAGES.has(specifier) || ALLOWED_BUILTINS.has(specifier);
      if (!allowed) forbidden.add(specifier);
    }
  }
  return [...forbidden].sort();
}

/** Example sources: .ts files in examples/src, except the index, tests and files starting with "_". */
export function selectExampleFiles(names) {
  return names.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.startsWith("_") && name !== "index.ts").sort();
}

function fail(message) {
  console.error(`examples:run: ${message}`);
  return 1;
}

export function main() {
  const names = selectExampleFiles(readdirSync(EXAMPLES_SOURCE));
  if (names.length === 0) return fail("no examples found in examples/src");
  for (const name of names) {
    const forbidden = findForbiddenImports(readFileSync(join(EXAMPLES_SOURCE, name), "utf8"));
    if (forbidden.length > 0) {
      return fail(`${name} imports ${forbidden.join(", ")}; examples may use only the domain packages and the allowed Node built-ins`);
    }
  }
  if (!existsSync(TYPESCRIPT_COMPILER)) return fail("typescript is not installed (run npm ci first)");
  const compile = spawnSync(process.execPath, [TYPESCRIPT_COMPILER, "-p", EXAMPLES_TSCONFIG], { cwd: REPO_ROOT, stdio: "inherit" });
  if (compile.status !== 0) return fail("compilation of examples/src failed");

  let failures = 0;
  for (const name of names) {
    const file = join(EXAMPLES_DIST, name.replace(/\.ts$/, ".js"));
    if (!existsSync(file)) {
      console.error(`examples:run: ${name} produced no output at ${toPosix(relative(REPO_ROOT, file))}`);
      failures += 1;
      continue;
    }
    const run = spawnSync(process.execPath, [file], { cwd: REPO_ROOT, encoding: "utf8" });
    const output = `${run.stdout}${run.stderr}`.split(/\r?\n/).filter((line) => line !== "");
    for (const line of output) console.log(`  [${basename(name, ".ts")}] ${line}`);
    if (run.status === 0) {
      console.log(`ok examples:run: ${name}`);
    } else {
      console.error(`examples:run: ${name} exited with ${String(run.status)}`);
      failures += 1;
    }
  }
  if (failures > 0) return 1;
  console.log(`ok examples:run: ${String(names.length)} example(s) passed`);
  return 0;
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main();
}
