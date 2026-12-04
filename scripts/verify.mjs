#!/usr/bin/env node
// npm run verify: the verification gate (Requirement 18.1, design "Verification gate", task 14.3).
//
// Runs the gates in order after a clean `npm ci`, and stops at the first failure. A missing
// gate fails the run before anything executes: a script that is not in package.json, a file
// that a script references but does not exist, or no test files for a required suite.
// Each gate's output is saved under reports/verify/<run id>/. A gate is PASS only when its
// command ran in this run and exited with code 0.
//
// Options: --dry-run checks the plan and writes the summary, without running any gate.
// Exit codes: 0 PASS (or planned in dry-run), 1 FAIL, 2 orchestrator error.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { REPO_ROOT, isEntryPoint, readJsonFile, sha256Hex, toPosix, writeTextFile } from "./lib/common.mjs";

const TOOLING_CONFIG = "scripts/vitest.tooling.config.mjs";
const TOOLING_COMMAND = `npx vitest run --config ${TOOLING_CONFIG}`;
const SECURITY_COMMAND = "npx vitest run --project unit security xss injection";
const SEARCH_ROOTS = ["packages", "apps", "tests", "test-support", "examples"];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", ".next", ".git", "coverage", "test-results", "playwright-report", "blob-report"]);
const SECURITY_TEST = /(?:security|xss|injection)[^/\\]*\.test\.ts$/i;
const TOOLING_TEST = /\.test\.mjs$/;
const FILE_REFERENCE = /(?:^|[\s"'`=])((?:\.{1,2}\/)?[\w@./-]+\.(?:mjs|cjs|js|json|ts))(?=$|[\s"'`])/g;

/** The gates in the order of the design. `script` names a root package.json script. */
export const GATE_STEPS = Object.freeze([
  { id: "dep-rules", title: "dependency rules (dependency-cruiser and forbidden-API scan)", script: "dep:check" },
  { id: "typecheck", title: "typecheck (tsc -b)", script: "typecheck" },
  { id: "lint", title: "lint (ESLint)", script: "lint" },
  { id: "build", title: "build", script: "build" },
  { id: "unit", title: "unit tests", script: "test:unit" },
  { id: "tooling", title: "tooling tests (scripts/)", command: TOOLING_COMMAND, requires: "tooling" },
  { id: "prop", title: "property tests", script: "test:prop" },
  { id: "int", title: "integration tests (including concurrency)", script: "test:int" },
  { id: "portability", title: "portability test", script: "portability" },
  { id: "security", title: "security tests", command: SECURITY_COMMAND, requires: "security" },
  { id: "e2e", title: "Playwright E2E tests", script: "test:e2e" },
  { id: "bench", title: "performance benchmark", script: "bench" },
  { id: "audit", title: "npm audit (high and critical)", command: "npm audit --audit-level=high" },
  { id: "secrets", title: "secrets scan (including .kiro and reports)", script: "scan:secrets" },
  { id: "license", title: "license check against the allowlist", script: "license:check" },
  { id: "inventory", title: "dependency and license inventory", script: "inventory" },
  { id: "examples", title: "examples (core financial packages)", script: "examples:run" },
]);

/** Files that a command or script body names, for example `scripts/verify.mjs`. */
export function referencedFiles(text) {
  return [...new Set([...text.matchAll(FILE_REFERENCE)].map((match) => match[1] ?? ""))].filter((path) => path !== "");
}

function commandOf(step) {
  return step.command ?? `npm run ${step.script ?? ""}`;
}

function scriptProblems(name, body, env) {
  const problems = [];
  for (const file of referencedFiles(body)) {
    if (!env.fileExists(file)) problems.push(`script "${name}" references missing file ${file}`);
  }
  const nested = /npm run (\S+) --workspace=(\S+)/.exec(body);
  if (nested !== null) {
    const nestedScript = nested[1] ?? "";
    const workspace = nested[2] ?? "";
    const nestedBody = env.workspaceScripts(workspace).get(nestedScript);
    if (nestedBody === undefined) {
      problems.push(`workspace ${workspace} has no script "${nestedScript}"`);
    } else {
      for (const file of referencedFiles(nestedBody)) {
        if (!env.fileExists(`${workspace}/${file}`)) problems.push(`workspace script "${nestedScript}" references missing file ${workspace}/${file}`);
      }
    }
  }
  return problems;
}

/** Checks that one gate can run: its script exists, its files exist and its test files exist. */
export function preflightStep(step, env) {
  const problems = [];
  if (step.script !== undefined) {
    const body = env.rootScripts.get(step.script);
    if (body === undefined) problems.push(`package.json has no script "${step.script}"`);
    else problems.push(...scriptProblems(step.script, body, env));
  }
  if (step.command !== undefined) {
    for (const file of referencedFiles(step.command)) {
      if (!env.fileExists(file)) problems.push(`command references missing file ${file}`);
    }
  }
  if (step.requires === "security" && env.securityTestFiles.length === 0) {
    problems.push("no security test files (*security*, *xss* or *injection* *.test.ts); see task 12.12");
  }
  if (step.requires === "tooling") {
    if (!env.fileExists(TOOLING_CONFIG)) problems.push(`missing ${TOOLING_CONFIG}`);
    if (env.toolingTests.length === 0) problems.push("no tooling tests under scripts/tests");
  }
  return { id: step.id, ok: problems.length === 0, problems };
}

/** Reads what the preflight needs from the repository. */
export function loadRepositoryEnv(root) {
  const rootManifest = readJsonFile(join(root, "package.json"));
  return {
    rootScripts: new Map(Object.entries(rootManifest.scripts ?? {})),
    fileExists: (path) => existsSync(join(root, path)),
    workspaceScripts: (workspace) => {
      const manifestPath = join(root, workspace, "package.json");
      return existsSync(manifestPath) ? new Map(Object.entries(readJsonFile(manifestPath).scripts ?? {})) : new Map();
    },
    securityTestFiles: SEARCH_ROOTS.flatMap((dir) => listFiles(join(root, dir), root, (path) => SECURITY_TEST.test(path))),
    toolingTests: listFiles(join(root, "scripts", "tests"), root, (path) => TOOLING_TEST.test(path)),
  };
}

function listFiles(directory, root, accept) {
  if (!existsSync(directory)) return [];
  const found = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
      } else if (entry.isFile()) {
        const path = toPosix(relative(root, full));
        if (accept(path)) found.push(path);
      }
    }
  }
  return found.sort();
}

/**
 * Runs the plan. `runCommand(command, { cwd, logPath })` resolves to { exitCode, error? } and
 * must write the captured output to logPath. `now()` returns milliseconds. Returns the
 * summary and the exit code. Writes summary.json and summary.md into `reportDir`.
 */
export async function runGate({ root, steps, env, runCommand, reportDir, runId, dryRun, now, environment = {} }) {
  const startedMs = now();
  mkdirSync(reportDir, { recursive: true });
  const preflight = steps.map((step) => preflightStep(step, env));
  const missing = preflight.filter((check) => !check.ok);
  const results = steps.map((step) => ({
    id: step.id,
    title: step.title,
    command: commandOf(step),
    status: "NOT_RUN",
    exitCode: null,
    durationMs: 0,
    log: null,
    problems: preflight.find((check) => check.id === step.id)?.problems ?? [],
  }));

  const finish = (status, exitCode) => {
    const summary = {
      schema: 1,
      runId,
      status,
      dryRun,
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: new Date(now()).toISOString(),
      environment,
      preflight: { ok: missing.length === 0, missingGates: missing.map((check) => check.id) },
      steps: results,
    };
    writeTextFile(join(reportDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    writeTextFile(join(reportDir, "summary.md"), renderSummary(summary));
    return { exitCode, summary };
  };

  if (missing.length > 0) return finish("FAIL", 1);
  if (dryRun) {
    for (const result of results) result.status = "PLANNED";
    return finish("PLANNED", 0);
  }

  let stopped = false;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const result = results[index];
    if (step === undefined || result === undefined || stopped) continue;
    const logPath = join(reportDir, `${step.id}.log`);
    const started = now();
    const outcome = await runCommand(commandOf(step), { cwd: root, logPath });
    result.durationMs = now() - started;
    result.exitCode = outcome.exitCode ?? null;
    result.log = toPosix(relative(root, logPath));
    if (outcome.error !== undefined) {
      result.status = "ERROR";
      result.error = outcome.error;
      stopped = true;
    } else if (outcome.exitCode === 0 && existsSync(logPath)) {
      result.status = "PASS";
    } else {
      result.status = "FAIL";
      stopped = true;
    }
  }
  const passed = results.every((result) => result.status === "PASS");
  return finish(passed ? "PASS" : "FAIL", passed ? 0 : 1);
}

function renderSummary(summary) {
  const lines = [
    `# Verification run ${summary.runId}`,
    "",
    `- Gate status: **${summary.status}**${summary.dryRun ? " (dry run, no gate executed)" : ""}`,
    `- Started: ${summary.startedAt}; finished: ${summary.finishedAt}`,
    `- Node.js ${summary.environment.node ?? "unknown"} on ${summary.environment.platform ?? "unknown"}`,
    `- Lockfile SHA-256: \`${summary.environment.lockfileSha256 ?? "unknown"}\``,
    `- Git: commit ${summary.environment.git?.commit ?? "unknown"}; changed entries ${String(summary.environment.git?.changedEntries ?? "unknown")}`,
    "",
    "| Gate | Status | Exit code | Duration (ms) | Output |",
    "| --- | --- | ---: | ---: | --- |",
    ...summary.steps.map((step) => `| ${step.title} | ${step.status} | ${String(step.exitCode)} | ${String(step.durationMs)} | ${step.log ?? "-"} |`),
  ];
  const problems = summary.steps.flatMap((step) => step.problems.map((problem) => `- ${step.id}: ${problem}`));
  if (problems.length > 0) lines.push("", "## Missing gates", "", ...problems);
  return `${lines.join("\n")}\n`;
}

/** Runs one command through the shell and saves its output. Output is also echoed to the console. */
export function runShell(command, { cwd, logPath }) {
  return new Promise((resolvePromise) => {
    const log = createWriteStream(logPath);
    const child = spawn(command, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      log.end(() => resolvePromise(outcome));
    };
    const relay = (chunk) => {
      log.write(chunk);
      process.stdout.write(chunk);
    };
    child.stdout.on("data", relay);
    child.stderr.on("data", relay);
    child.on("error", (error) => settle({ exitCode: null, error: error.message }));
    child.on("close", (code) => settle({ exitCode: code }));
  });
}

/** Facts that tie the run to a lockfile and a git state. Git may be absent or have no commits. */
export function gatherEnvironment(root) {
  const head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true });
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true });
  return {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    lockfileSha256: sha256Hex(readFileSync(join(root, "package-lock.json"), "utf8")),
    git: {
      commit: head.status === 0 ? head.stdout.trim() : "none",
      changedEntries: status.status === 0 ? status.stdout.split("\n").filter((line) => line.trim() !== "").length : null,
    },
  };
}

function runIdFor(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export async function main(argv = process.argv.slice(2)) {
  const unknown = argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) {
    console.error(`verify: unknown option ${unknown[0] ?? ""}. Usage: npm run verify [-- --dry-run]`);
    return 2;
  }
  const dryRun = argv.includes("--dry-run");
  const runId = runIdFor(Date.now());
  const reportDir = join(REPO_ROOT, "reports", "verify", runId);
  const { exitCode, summary } = await runGate({
    root: REPO_ROOT,
    steps: GATE_STEPS,
    env: loadRepositoryEnv(REPO_ROOT),
    runCommand: runShell,
    reportDir,
    runId,
    dryRun,
    now: () => Date.now(),
    environment: gatherEnvironment(REPO_ROOT),
  });
  for (const step of summary.steps) console.log(`  ${step.status.padEnd(8)} ${step.id}`);
  const reportPath = toPosix(relative(REPO_ROOT, reportDir));
  if (summary.status === "FAIL" && summary.preflight.ok === false) {
    for (const step of summary.steps) {
      for (const problem of step.problems) console.error(`  missing gate ${step.id}: ${problem}`);
    }
    console.error(`verify: preflight failed, no gate was executed. Output: ${reportPath}`);
  } else if (summary.status === "FAIL") {
    console.error(`verify: FAIL. Output: ${reportPath}`);
  } else {
    console.log(`verify: ${summary.status}. Output: ${reportPath}`);
  }
  return exitCode;
}

if (isEntryPoint(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`verify: orchestrator error: ${message}`);
      process.exitCode = 2;
    },
  );
}
