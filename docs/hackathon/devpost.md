# Devpost submission draft: FiscalBridge AI

> **Draft. Not submitted. Do not publish.** Fields in [brackets] are pending owner decisions. They are filled in at submission.

**Category:** Frankenstein

**Tagline:** Deterministic bank reconciliation. The AI explains; it never decides.

**Built with:** TypeScript, Node.js 24, Next.js 16, React 19, Tailwind CSS, Zod v4, fast-check, Vitest, Playwright, `@noble/hashes`, dependency-cruiser, npm workspaces, and Kiro (specs, steering, property-based testing).

**Repository:** [PENDING: public GitHub URL, filled in when the owner releases the repository.]

**Working app:** [PENDING: hosted demo URL or local run instructions.]

**Demo video:** [PENDING: YouTube URL, under 3 minutes.]

## Inspiration

Accountants match a bank statement to the company ledger one line at a time. Each line needs a reference, an amount and a date, and each mismatch needs a human decision. The work is slow. The usual shortcuts, such as rounding, guessing or matching on a shared reference, create wrong books without any warning.

## What it does

FiscalBridge AI imports a bank CSV and a ledger CSV through explicit import profiles.

- **Nothing is dropped silently.** A row that cannot be read becomes a visible row error.
- **Four rules run in a fixed order:** exact match, reference match, amount and date, and amount difference. Automatic reconciliation needs equal currency, amount, direction and account, and exactly one candidate on each side. An equal reference alone never reconciles automatically. Amount differences always go to review.
- **Anomalies come with evidence:** ambiguous candidates, possible duplicates, reference collisions, currency mismatches, possible bank fees and unmatched movements.
- **Explanations are read-only.** Each anomaly gets a plain-language explanation. In the demo, explanations come from a mock provider and carry a "Simulated AI" label. The real provider is off by default. No explanation can change a match, an amount or a status.
- **Reviewers decide.** A reviewer approves, rejects or reverses a match with a reason. Each decision carries an idempotency key and a run version. A repeated request replays the original outcome, and earlier decisions stay in the record.
- **Export.** The run exports to CSV, with spreadsheet formula characters neutralized in text cells.

## How we built it

Kiro drove the project from a written specification.

- **Specs.** `.kiro/specs/fiscalbridge-ai` holds 22 numbered requirements with acceptance criteria, a design document, and a task list with checkpoints. The spec follows a requirements-first workflow.
- **Steering.** Four steering files in `.kiro/steering` set the rules: exact money with no floating-point amounts, a pure engine, the allowed package graph, the technology stack and the verification gate.
- **Property-based testing.** Twelve fast-check properties cover the financial invariants: money exactness, no reuse of a movement, no automatic approval of ambiguity, safe automatic reconciliation, determinism, totals, state integrity and concurrency. Each property runs at least 100 cases. A failure prints the seed and the counterexample path, so the case can be replayed.
- **Architecture.** Framework-free TypeScript packages with Zod v4 contracts. An in-memory adapter with a shared contract test suite. Next.js 16 serves the UI and the HTTP API. An OpenAPI 3.1 document describes the API.

## Challenges

- **A concurrency counterexample.** Property 22 (one winner under concurrent decisions) found a case where a duplicate approval read its idempotency key before the original decision committed. After the original moved the run version, the duplicate returned a version conflict instead of replaying the original outcome. The decision flow in `decide-match.ts` now re-reads the key before it reports a conflict. A named regression test keeps the case.
- **Money without floats.** Amounts stay as bigint minor units. A property test covers exact value preservation.
- **Bounded work.** Candidate lists have a cap. A list that reaches the cap is saturated, and saturated matches always need review. The heaviest benchmark scenario still finished under the 5-second threshold on the measured machine.
- **Honest AI.** The AI layer is optional and labeled. Model output is validated against the reconciliation result. A failed check falls back to the deterministic explanation.

## Accomplishments

- Deterministic engine with explicit rules, evidence and review gates.
- A verification gate of 17 steps, `npm run verify`, passed in full after a clean `npm ci` (run `20261203T052150Z`): dependency rules, typecheck, lint, build, 1,315 unit tests, 82 tooling tests, 24 property tests in 12 files, 89 integration tests, 23 portability checks, 9 security tests, 68 Playwright tests (including accessibility checks with axe), the benchmark, `npm audit`, a secrets scan, a license check, the inventory and 5 runnable examples. The summary is in `docs/evidence/fb-cert-01/verify-summary.md`.
- Benchmark on 5,000 bank and 5,000 ledger movements: the Typical scenario had a median of 496.002 ms and the heaviest scenario, Large_Ambiguity, 4,655.475 ms against a 5,000 ms gate, with a peak heap of 661.5 MiB. One earlier run of the same gate failed at 10,023.736 ms; the table of all runs is in `docs/benchmarks/engine-benchmark.md`.
- Failures recorded as tests that failed before the fix and passed after it: session exhaustion, capacity recovery, secrets-scan exceptions, a read-only container and an unbounded audit log.
- A Docker image that runs as an unprivileged user on a read-only file system, built without `sharp` or libvips (checked by an inventory of the image), and a Playwright main-flow test from the landing page through the demo, anomalies, the simulated explanation, approve, reject, reverse and export.

## What we learned

- Writing invariants as steering and acceptance criteria as numbered requirements made gaps visible. The task list still shows 29 open items, 28 of them optional, so the team knows what remains.
- Property tests reach interleavings that example-based tests do not produce. P22 is one example.
- A checked box in a spec is not evidence. The team keeps captured output for every pass claim.

## What's next

- PostgreSQL 18 adapter behind the same ports, plus group matching and manual pairing (P1).
- Real provider only after the owner authorizes provider, model, key and budget.
- An ERP integration blueprint that stays generic and makes no certified-compatibility claim.

## Kiro usage

Kiro features used, with links to the repository artifacts, are in `kiro-development-evidence.md`. In short: spec-driven development (requirements, design, tasks), steering files, and property-based testing with a recorded counterexample and regression test.

## Try it

1. Install Node.js 24 or later, then run `npm ci`, `npm run build` and `npm run dev -w @fiscalbridge/web`.
2. Open the local address printed by the dev server and choose **Try instant demo**.
3. Open an anomaly. Its explanation is labeled "Simulated AI".
4. Approve, reject and reverse a match, then export the run.

There is no login. All data is synthetic. Session data expires after 30 minutes without activity (configurable), and users can erase it at any time.

[PENDING: confirm the run instructions with a clean `npm ci` before submitting.]

---

Demo with synthetic data. Not production financial software.
