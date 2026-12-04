#!/usr/bin/env node
// Portability test (Requirements 2.2 and 1.6). Run by `npm run portability`.
//
// Proves that the engine runs standalone, outside this monorepo and without the web stack:
//   1. Builds financial-contracts and reconciliation-core with `tsc -b`, naming only those
//      two projects, and asserts that the build graph contains no other project (no apps/web).
//   2. Packs both packages with `npm pack` into a git-ignored scratch directory.
//   3. Creates an isolated consumer project (outside the npm workspace globs) whose own
//      package.json depends only on the two tarballs, and installs it.
//   4. Runs consumer/check.mjs with Node 24: it imports both packages by name, reconciles a
//      fixture with amounts above 2^53 Minor_Units and asserts the expected result.
//   5. Asserts that the consumer's installed dependency tree is complete and contains no
//      Next.js, React, database driver, ORM or LLM SDK.
//
// The scratch directory node_modules/.cache/fiscalbridge-portability/ is deleted and
// recreated on every run. The script fails if the root package.json or package-lock.json
// change during the run. Exit code 0 = PASS, 1 = FAIL, 2 = harness error.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HERE = join(ROOT, "scripts", "portability-test");
const SCRATCH = join(ROOT, "node_modules", ".cache", "fiscalbridge-portability");
const TARBALLS = join(SCRATCH, "tarballs");
const CONSUMER = join(SCRATCH, "consumer");

const PACKAGES = [
  { name: "@fiscalbridge/financial-contracts", dir: "packages/financial-contracts" },
  { name: "@fiscalbridge/reconciliation-core", dir: "packages/reconciliation-core" },
];

// Packages that must not appear anywhere in the consumer's installed tree (Requirement 2.2).
// Kept in line with the lists in .dependency-cruiser.cjs.
const FORBIDDEN_EXACT = new Set([
  // web framework
  "next",
  "react",
  "react-dom",
  // database drivers and ORMs
  "pg",
  "pg-native",
  "pg-promise",
  "postgres",
  "@neondatabase/serverless",
  "@vercel/postgres",
  "mysql",
  "mysql2",
  "mariadb",
  "sqlite3",
  "better-sqlite3",
  "tedious",
  "mssql",
  "oracledb",
  "mongodb",
  "mongoose",
  "knex",
  "kysely",
  "drizzle-orm",
  "prisma",
  "@prisma/client",
  "typeorm",
  "sequelize",
  "objection",
  // LLM SDKs
  "openai",
  "@azure/openai",
  "@google/generative-ai",
  "@google/genai",
  "@google-cloud/vertexai",
  "cohere-ai",
  "groq-sdk",
  "together-ai",
  "replicate",
  "ollama",
  "@huggingface/inference",
  "ai",
  "langchain",
  "llamaindex",
]);
const FORBIDDEN_PATTERNS = [
  /^@next\//,
  /^@prisma\//,
  /^@mikro-orm\//,
  /^@openai\//,
  /^@anthropic-ai\//,
  /^@aws-sdk\/client-bedrock/,
  /^@mistralai\//,
  /^@ai-sdk\//,
  /^@langchain\//,
];

class StepFailure extends Error {}

const startedAt = process.hrtime.bigint();
const stepsDone = [];

// ---------------------------------------------------------------- helpers

function log(line = "") {
  console.log(line);
}

function step(title) {
  log("");
  log(`== ${title}`);
}

function fail(message) {
  throw new StepFailure(message);
}

function posix(path) {
  return path.split(sep).join("/");
}

/** Environment for child processes: no npm_* variables inherited from `npm run`, no NODE_PATH. */
function childEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower.startsWith("npm_") || lower === "node_path" || lower === "init_cwd") continue;
    env[key] = value;
  }
  return env;
}

/** Locates npm-cli.js so npm runs through this Node binary on every OS without a shell. */
function findNpmCli() {
  const candidates = [];
  const fromEnv = process.env.npm_execpath;
  if (fromEnv !== undefined && /npm-cli\.c?js$/.test(fromEnv)) candidates.push(fromEnv);
  const nodeDir = dirname(process.execPath);
  candidates.push(join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"));
  candidates.push(join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  return candidates.find((c) => existsSync(c));
}

const NPM_CLI = findNpmCli();

function run(label, command, args, cwd) {
  const shown = [command === process.execPath ? "node" : command, ...args].join(" ");
  log(`$ ${shown}   (cwd: ${posix(relative(ROOT, cwd)) || "."})`);
  const result = spawnSync(command, args, {
    cwd,
    env: childEnv(),
    encoding: "utf8",
    timeout: 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error !== undefined) fail(`${label}: could not start: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function npm(label, args, cwd) {
  if (NPM_CLI !== undefined) return run(label, process.execPath, [NPM_CLI, ...args], cwd);
  // Fallback: npm on PATH. Windows needs a shell for npm.cmd; arguments are quoted.
  const quoted = args.map((a) => (/^[\w@./:=-]+$/.test(a) ? a : `"${a.replaceAll('"', '\\"')}"`));
  log(`$ npm ${quoted.join(" ")}   (cwd: ${posix(relative(ROOT, cwd)) || "."})`);
  const result = spawnSync(`npm ${quoted.join(" ")}`, {
    cwd,
    env: childEnv(),
    encoding: "utf8",
    shell: true,
    timeout: 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error !== undefined) fail(`${label}: could not start npm: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function echo(text) {
  const trimmed = text.replace(/\r\n?/g, "\n").trimEnd();
  if (trimmed.length > 0) log(trimmed.replace(/^/gm, "  | "));
}

function requireSuccess(label, outcome) {
  if (outcome.status !== 0) {
    echo(outcome.stdout);
    echo(outcome.stderr);
    fail(`${label} exited with status ${String(outcome.status)}`);
  }
}

function sha256File(path) {
  return existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "(absent)";
}

/** Every installed package (name and path) under a node_modules directory, nested trees included. */
function installedPackages(nodeModules) {
  const found = [];
  const visit = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      if (entry.name.startsWith("@")) {
        for (const scoped of readdirSync(join(dir, entry.name), { withFileTypes: true })) {
          if (scoped.isDirectory() || scoped.isSymbolicLink()) addPackage(join(dir, entry.name, scoped.name));
        }
      } else {
        addPackage(join(dir, entry.name));
      }
    }
  };
  const addPackage = (pkgDir) => {
    const manifest = join(pkgDir, "package.json");
    if (existsSync(manifest)) {
      const json = JSON.parse(readFileSync(manifest, "utf8"));
      found.push({ name: json.name, version: json.version, path: posix(relative(CONSUMER, pkgDir)) });
    }
    visit(join(pkgDir, "node_modules"));
  };
  visit(nodeModules);
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

function isForbidden(name) {
  return FORBIDDEN_EXACT.has(name) || FORBIDDEN_PATTERNS.some((p) => p.test(name));
}

/** Names of every node in `npm ls --all --json` output. */
function namesFromLs(tree) {
  const names = new Set();
  const walk = (deps) => {
    for (const [name, node] of Object.entries(deps ?? {})) {
      names.add(name);
      walk(node.dependencies);
    }
  };
  walk(tree.dependencies);
  return names;
}

// ---------------------------------------------------------------- steps

function checkNodeVersion() {
  step("Node.js version");
  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  log(`node ${process.version} (${process.platform} ${process.arch})`);
  if (major < 24) fail(`Node.js 24 or later is required, found ${process.version}`);
  if (NPM_CLI === undefined) log("npm-cli.js not found next to node; falling back to npm on PATH");
  stepsDone.push(`node ${process.version}`);
}

function buildPackages() {
  step("Build financial-contracts and reconciliation-core with tsc -b (no apps/web)");
  const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) fail("typescript is not installed at the workspace root (run npm ci)");
  const projects = PACKAGES.map((p) => p.dir);
  const outcome = run("tsc -b", process.execPath, [tsc, "-b", "--verbose", ...projects], ROOT);
  echo(outcome.stdout);
  echo(outcome.stderr);
  requireSuccess("tsc -b", outcome);

  // `tsc -b --verbose` lists every project of the build graph after "Projects in this build:".
  const lines = outcome.stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes("Projects in this build"));
  if (start === -1) fail('tsc -b --verbose printed no "Projects in this build" list');
  const listed = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s+\*\s+(.+?)\s*$/.exec(line);
    if (m === null) break;
    listed.push(posix(m[1] ?? ""));
  }
  const expected = projects.map((d) => `${d}/tsconfig.json`).sort();
  const actual = [...listed].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`build graph must contain only ${expected.join(", ")}; tsc listed ${actual.join(", ") || "(nothing)"}`);
  }
  if (outcome.stdout.includes("apps/web")) fail("the build graph references apps/web");
  for (const p of PACKAGES) {
    for (const file of ["dist/index.js", "dist/index.d.ts"]) {
      if (!existsSync(join(ROOT, p.dir, file))) fail(`${p.dir}/${file} missing after the build`);
    }
  }
  log(`ok build graph = [${actual.join(", ")}]; apps/web not built`);
  stepsDone.push("tsc -b built only financial-contracts and reconciliation-core");
}

function packPackages() {
  step("Pack both packages with npm pack");
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(TARBALLS, { recursive: true });
  const tarballs = {};
  for (const p of PACKAGES) {
    const outcome = npm(`npm pack ${p.name}`, ["pack", "--json", "--pack-destination", TARBALLS], join(ROOT, p.dir));
    requireSuccess(`npm pack ${p.name}`, outcome);
    const jsonStart = outcome.stdout.indexOf("[");
    const [info] = JSON.parse(outcome.stdout.slice(jsonStart));
    if (info === undefined || info.name !== p.name) fail(`npm pack returned unexpected output for ${p.name}`);
    const files = info.files.map((f) => f.path);
    const unexpected = files.filter((f) => !/^(package\.json|README\.md|LICENSE(\.\w+)?|dist\/.+)$/i.test(f));
    if (unexpected.length > 0) fail(`${p.name} tarball contains files outside dist/: ${unexpected.join(", ")}`);
    if (!files.includes("dist/index.js")) fail(`${p.name} tarball has no dist/index.js`);
    if (files.some((f) => /\.test\.(js|d\.ts)$/.test(f))) fail(`${p.name} tarball ships test files`);
    if (!existsSync(join(TARBALLS, info.filename))) fail(`tarball ${info.filename} was not written`);
    tarballs[p.name] = info.filename;
    log(`ok ${info.filename} (${String(files.length)} files, ${String(info.size)} bytes, integrity ${info.integrity})`);
  }
  stepsDone.push(`packed ${Object.values(tarballs).join(", ")}`);
  return tarballs;
}

function createConsumer(tarballs) {
  step("Create the isolated consumer project");
  mkdirSync(CONSUMER, { recursive: true });
  const template = JSON.parse(readFileSync(join(HERE, "consumer", "package.json"), "utf8"));
  const dependencies = {};
  for (const p of PACKAGES) dependencies[p.name] = `file:../tarballs/${tarballs[p.name]}`;
  const manifest = {
    ...template,
    dependencies,
    // reconciliation-core depends on financial-contracts@0.0.0, which is not published:
    // pin it to the local tarball so npm never asks the registry for @fiscalbridge packages.
    overrides: { "@fiscalbridge/financial-contracts": "$@fiscalbridge/financial-contracts" },
  };
  writeFileSync(join(CONSUMER, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const file of ["check.mjs", "fixture.json"]) {
    cpSync(join(HERE, "consumer", file), join(CONSUMER, file));
  }
  log(`ok ${posix(relative(ROOT, CONSUMER))}/package.json dependencies: ${JSON.stringify(dependencies)}`);
}

function installConsumer() {
  step("Install the consumer (tarballs + their registry dependencies only)");
  const outcome = npm(
    "npm install",
    ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--prefer-offline", "--no-workspaces", "--loglevel=warn"],
    CONSUMER,
  );
  echo(outcome.stdout);
  echo(outcome.stderr);
  requireSuccess("npm install", outcome);
  stepsDone.push("isolated npm install succeeded");
}

function runConsumer() {
  step("Run the consumer script with Node 24");
  const outcome = run("consumer", process.execPath, ["check.mjs"], CONSUMER);
  echo(outcome.stdout);
  echo(outcome.stderr);
  requireSuccess("consumer check.mjs", outcome);
  stepsDone.push("consumer reconciled the >2^53 fixture with the expected result");
}

function checkInstalledTree() {
  step("Check the installed dependency tree");
  const ls = npm("npm ls", ["ls", "--all", "--json", "--no-workspaces"], CONSUMER);
  let tree;
  try {
    tree = JSON.parse(ls.stdout);
  } catch {
    echo(ls.stderr);
    fail("npm ls did not print JSON");
  }
  if (ls.status !== 0 || (tree.problems?.length ?? 0) > 0) {
    fail(`npm ls reports an incomplete tree: ${JSON.stringify(tree.problems ?? ls.stderr)}`);
  }
  const lsNames = namesFromLs(tree);
  const onDisk = installedPackages(join(CONSUMER, "node_modules"));
  for (const pkg of onDisk) log(`  installed ${pkg.name}@${pkg.version}  (${pkg.path})`);

  const allNames = new Set([...lsNames, ...onDisk.map((p) => p.name)]);
  for (const p of PACKAGES) {
    if (!allNames.has(p.name)) fail(`${p.name} is not installed in the consumer`);
  }
  const forbidden = [...allNames].filter(isForbidden).sort();
  if (forbidden.length > 0) fail(`forbidden packages in the installed tree: ${forbidden.join(", ")}`);
  const fiscalbridge = [...allNames].filter((n) => n.startsWith("@fiscalbridge/")).sort();
  const allowedOwn = PACKAGES.map((p) => p.name).sort();
  if (JSON.stringify(fiscalbridge) !== JSON.stringify(allowedOwn)) {
    fail(`only ${allowedOwn.join(", ")} may be installed from this repository; found ${fiscalbridge.join(", ")}`);
  }
  log(`ok ${String(allNames.size)} packages installed; npm ls reports no problems; no next/react/DB driver/ORM/LLM SDK`);
  stepsDone.push(`installed tree: ${[...allNames].sort().join(", ")}`);
}

// ---------------------------------------------------------------- main

function main() {
  log("FiscalBridge AI portability test (Requirements 2.2, 1.6)");
  const guarded = ["package.json", "package-lock.json"].map((f) => ({ f, before: sha256File(join(ROOT, f)) }));
  try {
    checkNodeVersion();
    buildPackages();
    const tarballs = packPackages();
    createConsumer(tarballs);
    installConsumer();
    runConsumer();
    checkInstalledTree();
  } finally {
    for (const g of guarded) {
      if (sha256File(join(ROOT, g.f)) !== g.before) {
        console.error(`portability: FAIL root ${g.f} changed during the run`);
        process.exitCode = 1;
      }
    }
  }
  if (process.exitCode === 1) return;
  const ms = (process.hrtime.bigint() - startedAt) / 1_000_000n;
  log("");
  log(`portability: PASS (${ms.toString()} ms)`);
  for (const s of stepsDone) log(`  - ${s}`);
}

try {
  main();
} catch (error) {
  if (error instanceof StepFailure) {
    console.error("");
    console.error(`portability: FAIL ${error.message}`);
    process.exitCode = 1;
  } else {
    console.error(`portability: harness error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    process.exitCode = 2;
  }
}
