#!/usr/bin/env node
// Benchmark_Runner CLI (Requirements 22.1–22.5, 6.16). Run by `npm run bench`.
//
// 1. Builds `reconciliation-core` and `financial-contracts` (`tsc -b
//    packages/reconciliation-core`, incremental) unless `--skip-build`.
// 2. For each scenario (Typical, Repeated_References, Identical_Amounts,
//    Large_Ambiguity) starts a fresh `node --expose-gc measure.mjs` child that
//    generates the seeded 5,000 × 5,000 dataset, runs `reconcile` 2 times as
//    warm-up and 10 times measured, and reports wall time and peak heap per run
//    (method in measure.mjs).
// 3. Computes median, p95 (nearest rank), min and max wall time and the peak
//    heap per scenario, records CPU model, core count, total memory, OS,
//    Node.js version, commit hash and seed, and writes
//    docs/benchmarks/results/engine-benchmark-results.json and .md.
// 4. Gate: PASS when the median wall time of every scenario is at most 5 s;
//    otherwise FAIL with the measured values. Exit code 0 on PASS, 1 on FAIL or
//    error. The results files are written in both cases when measurements exist.
//
// Usage: node scripts/benchmark-runner/run.mjs [--seed <0..4294967295>] [--out <dir>] [--skip-build]
// The warm-up count, measured run count and 5 s threshold are fixed (Requirement 22.2, 22.4).

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { MAX_SEED } from "../demo-generator/prng.mjs";
import { SCENARIO_NAMES } from "./scenarios.mjs";
import { bytesToMibText, maximum, median, minimum, nsToMsText, percentile } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const MEASURE_SCRIPT = join(HERE, "measure.mjs");

export const DEFAULT_SEED = 20261204;
const WARMUP_RUNS = 2;
const MEASURED_RUNS = 10;
const THRESHOLD_NS = 5_000_000_000n; // 5 s (Requirement 22.4)
const CHILD_TIMEOUT_MS = 20 * 60 * 1000;
const DEFAULT_OUT = "docs/benchmarks/results";
const RESULT_BASENAME = "engine-benchmark-results";

function optionValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function parseSeed(text) {
  if (text === undefined) return DEFAULT_SEED;
  if (!/^\d{1,10}$/.test(text)) throw new Error(`--seed must be an integer from 0 to ${String(MAX_SEED)}`);
  const seed = Number.parseInt(text, 10);
  if (seed > MAX_SEED) throw new Error(`--seed must be an integer from 0 to ${String(MAX_SEED)}`);
  return seed;
}

function toPosix(path) {
  return path.split(sep).join("/");
}

function build() {
  const require = createRequire(import.meta.url);
  const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  console.log("[bench] building reconciliation-core and financial-contracts (tsc -b packages/reconciliation-core)");
  const result = spawnSync(process.execPath, [tsc, "-b", "packages/reconciliation-core"], { cwd: REPO_ROOT, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`build failed with exit code ${String(result.status)}`);
}

function git(args) {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) return undefined;
  return result.stdout.trim();
}

function environment(seed) {
  const cpus = os.cpus();
  const commit = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  return {
    recordedAt: new Date().toISOString(),
    cpuModel: cpus[0]?.model.trim() ?? "unknown",
    logicalCores: cpus.length,
    totalMemoryBytes: os.totalmem(),
    os: `${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
    osVersion: os.version(),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    commitHash: commit ?? "none (no commit yet)",
    workingTreeDirty: status === undefined ? "unknown" : status.length > 0,
    seed,
  };
}

function measureScenario(name, seed) {
  console.log(`[bench] scenario ${name}: starting child process`);
  const result = spawnSync(
    process.execPath,
    ["--expose-gc", MEASURE_SCRIPT, "--scenario", name, "--seed", String(seed), "--warmup", String(WARMUP_RUNS), "--runs", String(MEASURED_RUNS)],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 * 1024 * 1024, timeout: CHILD_TIMEOUT_MS },
  );
  if (result.error !== undefined) return { scenario: name, error: `child process failed: ${result.error.message}` };
  if (result.status !== 0) return { scenario: name, error: `child process exited with code ${String(result.status)}${result.signal ? ` (signal ${result.signal})` : ""}` };
  const lines = result.stdout.trim().split(/\r?\n/);
  const raw = JSON.parse(lines[lines.length - 1] ?? "{}");
  const times = raw.measuredRuns.map((r) => BigInt(r.wallTimeNs));
  const peaks = raw.measuredRuns.map((r) => r.peakHeapUsedBytes);
  const deltas = raw.measuredRuns.map((r) => r.peakHeapDeltaBytes);
  const medianNs = median(times);
  return {
    scenario: name,
    scenarioSeed: raw.scenarioSeed,
    bankMovements: raw.bankMovements,
    ledgerMovements: raw.ledgerMovements,
    warmupRuns: raw.warmupRuns,
    measuredRunCount: raw.measuredRuns.length,
    wallTimeMs: {
      median: nsToMsText(medianNs),
      p95: nsToMsText(percentile(times, 95)),
      min: nsToMsText(minimum(times)),
      max: nsToMsText(maximum(times)),
      runs: times.map(nsToMsText),
    },
    peakHeapUsedBytes: Math.max(...peaks),
    peakHeapDeltaBytes: Math.max(...deltas),
    medianPeakHeapUsedBytes: Number(median(peaks.map(BigInt))),
    baselineHeapUsedBytes: Math.min(...raw.measuredRuns.map((r) => r.baselineHeapUsedBytes)),
    gcCountPerRun: raw.measuredRuns.map((r) => r.gcCount),
    maxRssBytes: raw.maxRssBytes,
    heapSizeLimitBytes: raw.heapSizeLimitBytes,
    datasetGenerationMs: raw.generationMs,
    sanity: raw.sanity,
    withinTarget: medianNs <= THRESHOLD_NS,
  };
}

function renderMarkdown(report) {
  const env = report.environment;
  const lines = [
    "# Engine benchmark results",
    "",
    `Generated by \`npm run bench\` (scripts/benchmark-runner) at ${env.recordedAt}. Every value below is measured by that run; nothing is estimated.`,
    "",
    `**Gate: ${report.gate}** (PASS when the median wall time of every scenario is at most 5 s, Requirement 22.4).`,
    "",
    "## Environment",
    "",
    "| Item | Value |",
    "|---|---|",
    `| CPU model | ${env.cpuModel} |`,
    `| Logical cores | ${String(env.logicalCores)} |`,
    `| Total memory | ${bytesToMibText(env.totalMemoryBytes)} MiB |`,
    `| OS | ${env.os}; ${env.osVersion} |`,
    `| Node.js | ${env.nodeVersion} (V8 ${env.v8Version}) |`,
    `| Commit | ${env.commitHash}${env.workingTreeDirty === true ? " (working tree has uncommitted changes)" : ""} |`,
    `| Seed | ${String(env.seed)} |`,
    `| Runs | ${String(WARMUP_RUNS)} warm-up + ${String(MEASURED_RUNS)} measured per scenario, each scenario in a fresh process |`,
    "",
    "## Results (5,000 bank × 5,000 ledger movements, default Rule_Config)",
    "",
    "| Scenario | Median ms | p95 ms | Min ms | Max ms | Peak heap MiB | Peak heap over baseline MiB | Max RSS MiB | Within 5 s |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const s of report.scenarios) {
    if (s.error !== undefined) {
      lines.push(`| ${s.scenario} | error: ${s.error} | | | | | | | no |`);
      continue;
    }
    lines.push(
      `| ${s.scenario} | ${s.wallTimeMs.median} | ${s.wallTimeMs.p95} | ${s.wallTimeMs.min} | ${s.wallTimeMs.max} | ${bytesToMibText(s.peakHeapUsedBytes)} | ${bytesToMibText(s.peakHeapDeltaBytes)} | ${bytesToMibText(s.maxRssBytes)} | ${s.withinTarget ? "yes" : "no"} |`,
    );
  }
  lines.push(
    "",
    "## Sanity counts (identical in every measured run)",
    "",
    "| Scenario | Matches | Anomalies | Saturated Ambiguous_Match | Movement_Status |",
    "|---|---|---|---|---|",
  );
  for (const s of report.scenarios) {
    if (s.error !== undefined) continue;
    const statuses = Object.entries(s.sanity.movementStatus).map(([k, v]) => `${k} ${String(v)}`).join(", ");
    lines.push(`| ${s.scenario} | ${String(s.sanity.matches)} | ${String(s.sanity.anomalies)} | ${String(s.sanity.saturatedAmbiguities)} | ${statuses} |`);
  }
  lines.push(
    "",
    "## Method",
    "",
    "- Wall time: `process.hrtime.bigint()` around the `reconcile` call only; dataset generation and GC are excluded. p95 uses the nearest-rank method (with 10 runs it equals the maximum).",
    "- Peak heap: per measured run, two forced full GCs, then a `v8.GCProfiler` records V8 heap statistics at the start of every GC during the call. Peak = max(used heap at the start of each GC, used heap right after the call). The table shows the largest peak over the 10 runs; \"over baseline\" subtracts the used heap after the forced GCs (the dataset itself is in the baseline). The figure covers the V8 JavaScript heap only.",
    "- Max RSS: peak resident set size of the scenario's child process (`process.resourceUsage().maxRSS`), dataset generation included.",
    "- Full per-run values are in `engine-benchmark-results.json`.",
    "",
  );
  return lines.join("\n");
}

function main(argv) {
  const seed = parseSeed(optionValue(argv, "--seed"));
  const outDir = resolve(REPO_ROOT, optionValue(argv, "--out") ?? DEFAULT_OUT);
  if (!argv.includes("--skip-build")) build();

  const scenarios = SCENARIO_NAMES.map((name) => measureScenario(name, seed));
  const failed = scenarios.filter((s) => s.error !== undefined || !s.withinTarget);
  const gate = failed.length === 0 ? "PASS" : "FAIL";
  const report = {
    benchmark: "reconciliation-core reconcile()",
    gate,
    thresholdMedianMs: nsToMsText(THRESHOLD_NS),
    warmupRuns: WARMUP_RUNS,
    measuredRuns: MEASURED_RUNS,
    environment: environment(seed),
    scenarios,
  };

  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `${RESULT_BASENAME}.json`);
  const mdPath = join(outDir, `${RESULT_BASENAME}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");

  console.log("");
  console.log("scenario              median ms    p95 ms       peak heap MiB  within 5 s");
  for (const s of scenarios) {
    if (s.error !== undefined) {
      console.log(`${s.scenario.padEnd(22)}ERROR ${s.error}`);
      continue;
    }
    console.log(
      `${s.scenario.padEnd(22)}${s.wallTimeMs.median.padEnd(13)}${s.wallTimeMs.p95.padEnd(13)}${bytesToMibText(s.peakHeapUsedBytes).padEnd(15)}${s.withinTarget ? "yes" : "NO"}`,
    );
  }
  console.log(`wrote ${toPosix(relative(REPO_ROOT, jsonPath))}`);
  console.log(`wrote ${toPosix(relative(REPO_ROOT, mdPath))}`);
  console.log(`benchmark gate: ${gate}`);
  if (gate !== "PASS") process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`[bench] error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
