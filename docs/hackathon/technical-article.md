# Specs, steering and property tests: building a deterministic reconciliation engine with Kiro

> **Draft.** Not published. Publishing outside the repository needs the owner's authorization.

Matching a bank statement to a ledger looks like a small problem. It stops looking small when every wrong match is a wrong entry in someone's books. This article describes how FiscalBridge AI was built with Kiro, what the repository shows about that process, and what it does not show.

## The constraint that shaped the design

Two rules came first. Money is exact: amounts are bigint minor units with a fixed scale, and no amount ever passes through a JavaScript `number`. The engine is pure: the same bank and ledger input always gives the same result, with no clock, randomness or I/O inside the engine. An AI layer may explain anomalies, but it may not change a match, an amount or a status.

Those rules are easy to state and easy to break in one line of code. The project needed them written down where the coding assistant reads them every time.

## Specs as the contract

The spec lives in `.kiro/specs/fiscalbridge-ai`. It has three documents:

- `requirements.md` with 22 numbered requirements. Twenty are P0 (needed for the hackathon submission) and two are P1 (after P0). Each acceptance criterion is a single testable statement, written with "SHALL".
- `design.md` with the architecture, the ports and the state model.
- `tasks.md` with the implementation plan. Each task names the requirements it covers. Sub-tasks that are not required for the MVP carry an asterisk.

The `.config.kiro` file sets the workflow to requirements-first. Kiro's task execution records each run in `tasks.meta.json`. That file holds 84 task keys and 220 timestamped events. The first event is at 2026-12-01 01:34 UTC. The last is at 2026-12-02 01:44 UTC. The original file also holds execution and chat-session identifiers, so it is not committed; [`docs/evidence/kiro/tasks-meta-sanitized.json`](../evidence/kiro/tasks-meta-sanitized.json) keeps the counts, the timestamps and the property-test results without the identifiers.

The task list is honest about progress only when someone keeps it so. At the time of writing, 87 items are checked and 29 are open, 28 of them optional. Some checked boxes are simple to verify. Others are not, and we say so in the pass claims below.

## Steering as the rules

Four steering files in `.kiro/steering` hold the constraints: `financial-invariants.md`, `product.md`, `structure.md` and `tech.md`. They define the allowed package graph, the forbidden APIs in the pure packages, the stack and the verification gate. In the Kiro IDE, the steering files load as workspace rules, so the constraints travel with each task.

Steering did not replace checks. The repository also has a dependency-rule configuration and a forbidden-API scan. Those checks run in the gate. `npm run verify` (`scripts/verify.mjs`) runs 17 gates in a fixed order and stops at the first failure. In the FB-CERT-01 run `20261203T052150Z` all 17 passed after a clean `npm ci` ([`verify-summary.md`](../evidence/fb-cert-01/verify-summary.md)).

## Property tests, and the one counterexample we can document

The spec names 12 properties that the financial core must satisfy. They cover money exactness, no reuse of a movement, no automatic approval of ambiguous matches, safe automatic reconciliation, determinism, totals, state integrity, ambiguity non-bypass, and concurrency with a single winner. The repository has one test file for each property, and `tasks.meta.json` records all 12 as passed on 2026-12-01 (UTC).

Each property runs at least 100 cases. The seed comes from `FC_SEED` and falls back to a fixed default. When a property fails, the output names the seed and the counterexample path, so the same case can be replayed.

The most useful result came from Property 22. A duplicate approval of the same match arrived while the original approval was in flight. The duplicate read its idempotency key before the original committed. When it re-checked the run version, the version had moved, so the duplicate returned `VERSION_CONFLICT` instead of replaying the original outcome. The reviewer would have seen an error for a decision that had already succeeded.

The fix sits in the decision flow of `decide-match.ts`. Step 4 now re-reads the idempotency key before it reports a version conflict. A stored key with the same payload replays the original outcome. The regression test `tests/regressions/p22-concurrent-duplicate-stale-key-read.test.ts` keeps the counterexample, with its seed and path, and checks the expected result.

Two limits apply to this story. The repository does not keep the failing output from before the fix, so the red step cannot be shown from the repository alone. We also found no other defect in the repository that is documented the same way, so this article does not claim others.

## What the certification run found

Before the gate passed, it failed. Each failure became a test that failed first and passed after the fix, and the output of both runs is kept in [`docs/evidence/fb-cert-01`](../evidence/fb-cert-01):

- **Session exhaustion.** A client that kept opening sessions could hold all 100 slots. The app now limits session creation per process and, behind trusted reverse proxies, per client; the session lifetime and the number of trusted proxies come from documented settings (`red-session-exhaustion-web.txt`, `green-session-exhaustion-web.txt`).
- **Capacity recovery.** At the session limit no slot was freed for a new visitor. The app now erases the least recently active session, but only one that has been idle past a protection window (`red-reclaim-idle-session.txt`, `green-reclaim-idle-session.txt`).
- **Secrets scan exceptions.** An exception could cover more than the line a reviewer had read. Each exception now names its file and lines (`red-secrets-line-bound.txt`, `green-secrets-line-bound.txt`).
- **Read-only container.** The server tried to create an image cache directory on a read-only file system and logged an unhandled rejection. The image optimizer cache is now off (`red-image-disk-cache.txt`, `red-docker-readonly-cache-log.txt`, `green-image-disk-cache.txt`).

The benchmark gate also failed once. In verify run `20261203T030559Z` the largest scenario had a median of 10,023.736 ms against a 5,000 ms threshold, on the same engine code that had measured 4,399.853 ms two days earlier. The engine was then optimized with identical output: the SHA-256 of the full result is the same before and after for all four scenarios ([`engine-before.txt`](../evidence/fb-cert-01/engine-before.txt), [`engine-after.txt`](../evidence/fb-cert-01/engine-after.txt)).

The release preparation after the certification found one more defect: the audit log kept one deletion record for every session ever erased, so session churn or repeated deletions of unknown IDs grew it without limit. The test that showed it (300 deletions stored 60,492 bytes where five records were allowed) is in [`red-audit-retention.txt`](../evidence/fb-release-prep-01/red-audit-retention.txt), and the bounded version passes in [`green-audit-retention.txt`](../evidence/fb-release-prep-01/green-audit-retention.txt).

## What the numbers show

The certified benchmark is in verify run `20261203T052150Z`, on a single Windows 11 workstation with Node.js 24.22.1. With 5,000 bank and 5,000 ledger movements, the Typical scenario had a median of 496.002 ms and the Large_Ambiguity scenario a median of 4,655.475 ms. The gate threshold is 5 seconds per scenario, so the heaviest case sits at 93% of it. The same scenario measured 3,650.271 ms in a standalone run after the engine change, and 10,023.736 ms in the failed run: on this machine the result depends on the load at the moment of the run. The benchmark records peak V8 heap and maximum resident memory next to wall time (661.5 MiB peak heap for the heaviest scenario). The numbers come from one machine, and they do not predict other hardware. The full tables are in [`engine-benchmark.md`](../benchmarks/engine-benchmark.md).

## What we could not verify

- The repository has no commits yet, so git history cannot show the order in which the work happened.
- The gate ran on one Windows machine. The Linux license evaluation used the lockfile and the inspected Docker image; no Linux machine ran the gate.
- No hosted deployment exists. The container was started and checked locally only, and the HTTPS reverse proxy configuration is documented and tested as text, not deployed.
- The repository holds no record of a Kiro hook firing inside the IDE.
- P1 (PostgreSQL adapter, group matching, manual pairing) is not started.

We report these gaps in the repository instead of hiding them behind a checkmark.

## Takeaways

- A spec is only as useful as its checkboxes are honest. Keep the open list visible.
- Steering works best when each rule can be checked by a tool, not only read by a model.
- Property tests found an interleaving that a human reviewer would not have written down as a test case. Keep the seed and the path, and turn each counterexample into a named regression test.
- Write the pass claim last, and attach the output that proves it.
