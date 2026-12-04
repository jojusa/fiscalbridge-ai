# Engine benchmark

Measured values only. Each table names the run it was copied from. The machine-readable results of the latest run are in [`results/engine-benchmark-results.json`](results/engine-benchmark-results.json) and [`results/engine-benchmark-results.md`](results/engine-benchmark-results.md).

> Demo with synthetic data. Not production financial software.

## What is measured

`npm run bench` (`scripts/benchmark-runner/`) reconciles 5,000 bank movements against 5,000 ledger movements with the default Rule_Config in four synthetic scenarios: Typical, Repeated_References, Identical_Amounts and Large_Ambiguity (100 groups of 50 × 50 mutual candidates, every movement saturated above Max_Candidates_Per_Movement 20). Each scenario runs in a fresh Node.js process: 2 warm-up runs and 10 measured runs. Wall time covers the `reconcile` call only. Peak V8 heap is recorded next to wall time (financial invariant 9). Gate: the median of every scenario is at most 5 s (Requirement 22.4).

Hardware for every run below: AMD Ryzen 9 270, 16 logical cores, 48 GiB RAM, Windows 11 Pro, Node.js v24.22.1. The machine also ran other projects' containers and processes that this repository does not control. The FB-CERT-01 runs were made with a system CPU load between 71% and 100% (Windows `LoadPercentage`, sampled during the session), so these figures are upper bounds for this hardware, not a quiet-machine baseline.

## Certified run (FB-CERT-01, `npm run verify` 20261203T052150Z)

Copied from `docs/evidence/fb-cert-01/verify-bench.txt` and `results/engine-benchmark-results.md` (generated 2026-12-03T05:29:58Z, seed 20261204). Gate: **PASS**.

| Scenario | Median ms | p95 ms | Min ms | Max ms | Peak heap MiB | Max RSS MiB | Within 5 s |
|---|---:|---:|---:|---:|---:|---:|---|
| Typical | 496.002 | 732.990 | 446.200 | 732.990 | 100.8 | 239.5 | yes |
| Repeated_References | 431.040 | 713.476 | 402.350 | 713.476 | 95.1 | 223.6 | yes |
| Identical_Amounts | 2815.351 | 4086.924 | 2480.170 | 4086.924 | 405.5 | 553.5 | yes |
| Large_Ambiguity | 4655.475 | 6395.056 | 4051.100 | 6395.056 | 661.5 | 809.1 | yes |

Sanity counts, identical in every measured run: Large_Ambiguity 160,000 Matches (all Pending_Review), 10,300 anomalies, 10,000 saturated Ambiguous_Match; Identical_Amounts 98,317 Matches, 5,054 saturated.

Large_Ambiguity used 93% of the threshold in this run, and its p95 was above 5 s. The margin is thin on a loaded machine.

## History of Large_Ambiguity

| Run | Engine | Median ms | p95 ms | Peak heap MiB | Gate | Source |
|---|---|---:|---:|---:|---|---|
| 2026-12-01 13:40 UTC | before FB-CERT-01 | 4399.853 | 4605.786 | 628.7 | PASS | earlier `results/` file, quoted in the README before FB-CERT-01 |
| 2026-12-03 03:05 UTC, verify 20261203T030559Z | before FB-CERT-01 | 10023.736 | 11537.657 | 628.9 | **FAIL** | `docs/evidence/fb-cert-01/verify-run-2.txt` |
| 2026-12-03, `npm run bench` | after FB-CERT-01 | 3650.271 | 4489.838 | 661.1 | PASS | `docs/evidence/fb-cert-01/bench-after-opt.txt` |
| 2026-12-03 05:29 UTC, verify 20261203T052150Z | after FB-CERT-01 | 4655.475 | 6395.056 | 661.5 | PASS | certified run above |
| 2026-12-03 19:27 UTC, verify 20261203T192232Z | after FB-RELEASE-PREP-01 | 2516.318 | 2896.563 | 660.5 | PASS | `docs/evidence/fb-release-prep-01/verify-bench.txt` |
| 2026-12-03 21:30 UTC, verify 20261203T212551Z | after FB-FINAL-01 | 3113.674 | 4072.867 | 660.9 | PASS | `docs/evidence/fb-final-01/verify-bench.txt` |

## FB-CERT-01 engine change

The failing run (median 10.0 s) came from the same engine code as the 4.4 s run of 2026-12-01: `reconciliation-core` sources had not changed since 2026-12-01, and the machine load was high. A CPU profile of one Large_Ambiguity run (`docs/evidence/fb-cert-01/profile-large-ambiguity.mjs`) showed the time in building Match Evidence and IDs twice for every ambiguous pair (once from each side), in per-call string concatenation of Evidence field names, and in a sort comparator that recomputed its key. FB-CERT-01 changed three internal functions, with no change to rules, contracts or output:

- `rules.ts`: an ambiguous pair recorded by both of its movements is built once. Its Match ID depends only on the rule and the two Movement_IDs, so the second copy was identical and was already discarded by `addMatch`.
- `evidence.ts`: compared-field names are built once per prefix; values are written in the same order as before.
- `rules.ts` `byKey`: each sort key is computed once (stable sort, unique keys, same order).

Equivalence: the SHA-256 of the full `reconcile` output (bigints written as strings) is identical before and after for all four scenarios (`docs/evidence/fb-cert-01/engine-before.txt`, `engine-after.txt`, seed 20261201). The 175 unit and property tests of `reconciliation-core` pass (`docs/evidence/fb-cert-01/core-tests-after-opt.txt`), and so does the whole verification run. Back-to-back runs of 3 calls each on the same loaded machine: Large_Ambiguity 4579–5853 ms before and 3379–4032 ms after; Identical_Amounts 3067–4601 ms before and 1808–2759 ms after. Peak heap of Large_Ambiguity rose from about 629 MiB to about 661 MiB (the set of built pairs).

## Reproduce

```bash
npm ci
npm run build
npm run bench        # writes docs/benchmarks/results/engine-benchmark-results.{json,md}
```

Results depend on the hardware and on what else runs on the machine. Run on an otherwise idle machine for a baseline.
