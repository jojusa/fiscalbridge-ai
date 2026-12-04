// Benchmark_Runner child process: measures one scenario (Requirements 22.2, 6.16;
// financial invariant 9, "peak heap per scenario next to wall time").
//
// Started by run.mjs as `node --expose-gc measure.mjs --scenario <name> --seed <n>
// --warmup <n> --runs <n>`, one fresh process per scenario so scenarios cannot
// share heap state. Prints progress on stderr and one JSON line on stdout.
//
// Wall time: `process.hrtime.bigint()` immediately before and after the
// `reconcile(bank, ledger, DEFAULT_RULE_CONFIG)` call only. Dataset generation,
// garbage collection and result inspection are outside the timed region.
//
// Peak heap of one run: before the run, two forced full GCs (`gc()`) and the
// baseline `usedHeapSize` (V8 heap statistics; the dataset is live and counted
// in the baseline). During the run a `v8.GCProfiler` records V8 heap statistics
// at the start of every garbage collection. Used heap only grows between
// collections through allocation (concurrent sweeping can only lower it), so
// the maximum used heap during the call is observed either at the start of a
// collection or at the end of the call. The reported peak is
// max(usedHeapSize at the start of every GC during the call, usedHeapSize right
// after the call returns), and the peak delta is that value minus the baseline.
// The method covers the V8 JavaScript heap only (not off-heap malloc memory or
// RSS); `maxRssBytes` reports the whole child process' peak resident set
// (dataset generation included) as a separate figure. The GCProfiler is active
// during the timed call; its cost is one statistics snapshot per GC.

import { performance } from "node:perf_hooks";
import process from "node:process";
import v8 from "node:v8";
import { DEFAULT_CURRENCY_TABLE } from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, reconcile } from "@fiscalbridge/reconciliation-core";
import { buildScenario, scenarioSeed } from "./scenarios.mjs";

function optionValue(argv, name) {
  const index = argv.indexOf(name);
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) throw new Error(`${name} is required`);
  return value;
}

function intOption(argv, name) {
  const text = optionValue(argv, name);
  if (!/^\d{1,10}$/.test(text)) throw new Error(`${name} must be a non-negative integer`);
  return Number.parseInt(text, 10);
}

function forceGc() {
  const gc = globalThis.gc;
  if (typeof gc !== "function") throw new Error("measure.mjs must run with --expose-gc");
  gc();
  gc();
}

function countBy(items, key) {
  const out = {};
  for (const item of items) {
    const k = key(item);
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Counts that make a result comparable across runs and show the scenario exercised the engine. */
function sanityOf(result) {
  return {
    matches: result.matches.length,
    anomalies: result.anomalies.length,
    matchesByRuleAndStatus: countBy(result.matches, (m) => `${m.ruleId}/${m.status}`),
    anomaliesByType: countBy(result.anomalies, (a) => a.type),
    movementStatus: countBy(Object.values(result.movementStatus), (s) => s),
    saturatedAmbiguities: result.anomalies.filter(
      (a) => a.type === "Ambiguous_Match" && a.evidence.candidateTotal !== undefined && a.evidence.candidateTotal > DEFAULT_RULE_CONFIG.maxCandidatesPerMovement,
    ).length,
  };
}

function runOnce(bank, ledger) {
  forceGc();
  const baselineHeapUsedBytes = v8.getHeapStatistics().used_heap_size;
  const profiler = new v8.GCProfiler();
  profiler.start();
  const t0 = process.hrtime.bigint();
  const result = reconcile(bank, ledger, DEFAULT_RULE_CONFIG, { currencyTable: DEFAULT_CURRENCY_TABLE });
  const t1 = process.hrtime.bigint();
  const endHeapUsedBytes = v8.getHeapStatistics().used_heap_size;
  const gcStats = profiler.stop();
  let peakHeapUsedBytes = endHeapUsedBytes;
  for (const entry of gcStats?.statistics ?? []) {
    const used = entry.beforeGC.heapStatistics.usedHeapSize;
    if (used > peakHeapUsedBytes) peakHeapUsedBytes = used;
  }
  if (!result.ok) throw new Error(`reconcile returned error ${String(result.error)}`);
  return {
    result: result.value,
    wallTimeNs: t1 - t0,
    baselineHeapUsedBytes,
    peakHeapUsedBytes,
    peakHeapDeltaBytes: peakHeapUsedBytes - baselineHeapUsedBytes,
    gcCount: gcStats?.statistics.length ?? 0,
  };
}

function main(argv) {
  const scenario = optionValue(argv, "--scenario");
  const seed = intOption(argv, "--seed");
  const warmup = intOption(argv, "--warmup");
  const runs = intOption(argv, "--runs");
  if (runs < 1) throw new Error("--runs must be at least 1");

  const g0 = performance.now();
  const { bank, ledger } = buildScenario(scenario, seed);
  const generationMs = Math.round(performance.now() - g0);
  process.stderr.write(`[bench] ${scenario}: generated ${String(bank.length)} bank + ${String(ledger.length)} ledger movements in ${String(generationMs)} ms\n`);

  let reference;
  for (let i = 0; i < warmup; i += 1) {
    const run = runOnce(bank, ledger);
    reference ??= sanityOf(run.result);
    process.stderr.write(`[bench] ${scenario}: warm-up ${String(i + 1)}/${String(warmup)} ${String(run.wallTimeNs / 1_000_000n)} ms\n`);
  }

  const measured = [];
  for (let i = 0; i < runs; i += 1) {
    const run = runOnce(bank, ledger);
    const sanity = sanityOf(run.result);
    reference ??= sanity;
    if (JSON.stringify(sanity) !== JSON.stringify(reference)) {
      throw new Error(`${scenario}: run ${String(i + 1)} produced a different result shape (non-deterministic output)`);
    }
    measured.push({
      wallTimeNs: run.wallTimeNs.toString(),
      baselineHeapUsedBytes: run.baselineHeapUsedBytes,
      peakHeapUsedBytes: run.peakHeapUsedBytes,
      peakHeapDeltaBytes: run.peakHeapDeltaBytes,
      gcCount: run.gcCount,
    });
    process.stderr.write(
      `[bench] ${scenario}: run ${String(i + 1)}/${String(runs)} ${String(run.wallTimeNs / 1_000_000n)} ms, peak heap ${String(Math.round(run.peakHeapUsedBytes / 1_048_576))} MiB\n`,
    );
  }

  const output = {
    scenario,
    scenarioSeed: scenarioSeed(scenario, seed),
    bankMovements: bank.length,
    ledgerMovements: ledger.length,
    generationMs,
    warmupRuns: warmup,
    measuredRuns: measured,
    sanity: reference,
    heapSizeLimitBytes: v8.getHeapStatistics().heap_size_limit,
    maxRssBytes: process.resourceUsage().maxRSS * 1024,
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[bench] error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
