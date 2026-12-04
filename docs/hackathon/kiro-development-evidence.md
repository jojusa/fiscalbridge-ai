# Kiro development evidence

> **Draft.** Lists only Kiro features with artifacts in this repository. Items in brackets must be confirmed by the team before submission.

FiscalBridge AI was developed with Kiro. This file lists the Kiro features the repository shows were used, links each one to its artifacts, and states what the repository cannot prove.

## Features used

| Kiro feature | How it was used | Artifacts |
|---|---|---|
| Specs (requirements-first workflow) | Requirements, design and a task list live in spec files. Tasks are checked off as they complete. Sub-tasks that are optional for the MVP carry an asterisk. | [`requirements.md`](../../.kiro/specs/fiscalbridge-ai/requirements.md), [`design.md`](../../.kiro/specs/fiscalbridge-ai/design.md), [`tasks.md`](../../.kiro/specs/fiscalbridge-ai/tasks.md), [`.config.kiro`](../../.kiro/specs/fiscalbridge-ai/.config.kiro) |
| Task execution history | Kiro recorded spec task executions with timestamps. | [`tasks-meta-sanitized.json`](../evidence/kiro/tasks-meta-sanitized.json), field `executionHistory`: 84 task keys, 220 events, from 2026-12-01 01:34 UTC to 2026-12-02 01:44 UTC. The original `tasks.meta.json` stays local (not committed) because it holds execution and chat-session identifiers; the sanitized copy has the same counts and timestamps without them |
| Steering | Four steering files set binding rules: exact money, a pure engine, the allowed package graph, the stack and the verification gate. They load as workspace rules in the Kiro IDE. | [`financial-invariants.md`](../../.kiro/steering/financial-invariants.md), [`product.md`](../../.kiro/steering/product.md), [`structure.md`](../../.kiro/steering/structure.md), [`tech.md`](../../.kiro/steering/tech.md) |
| Property-based testing | Twelve fast-check properties cover the financial core. Each runs at least 100 cases and reports its seed and counterexample path on failure. | Property files: [P02](../../packages/financial-contracts/test/properties/p02-money-guard.prop.test.ts), [P03](../../packages/financial-contracts/test/properties/p03-money-arithmetic.prop.test.ts), [P04](../../packages/financial-contracts/test/properties/p04-money-roundtrip.prop.test.ts), [P05](../../tests/properties/p05-exact-value.prop.test.ts), [P10](../../packages/reconciliation-core/test/properties/p10-no-reuse.prop.test.ts), [P11](../../packages/reconciliation-core/test/properties/p11-no-auto-ambiguity.prop.test.ts), [P12](../../packages/reconciliation-core/test/properties/p12-safe-auto.prop.test.ts), [P13](../../packages/reconciliation-core/test/properties/p13-determinism.prop.test.ts), [P17](../../packages/reconciliation-core/test/properties/p17-totals.prop.test.ts), [P19](../../packages/reconciliation-core/test/properties/p19-ambiguity-non-bypass.prop.test.ts), [P21](../../packages/reconciliation-core/test/properties/p21-state-invariant.prop.test.ts), [P22](../../tests/properties/p22-concurrency.prop.test.ts). Replay helper: [`fc-config.ts`](../../test-support/fc-config.ts). Recorded results: [`tasks-meta-sanitized.json`](../evidence/kiro/tasks-meta-sanitized.json), field `pbtResults` (12 entries, all `passed`, 2026-12-01 UTC). The 24 property-test cases in these 12 files also passed in the FB-CERT-01 gate (`docs/evidence/fb-cert-01/verify-summary.md`). |
| Counterexample to regression test | A property test found a concurrency counterexample. The team kept it as a named regression test, and the decision flow was changed to handle it. | [`p22-concurrent-duplicate-stale-key-read.test.ts`](../../tests/regressions/p22-concurrent-duplicate-stale-key-read.test.ts), [`decide-match.ts`](../../packages/reconciliation-application/src/use-cases/decide-match.ts) (step 4 in the header comment) |
| Hooks | Two PostFileSave command hooks run checks and write no file, so they cannot trigger themselves. One runs the unit and property tests of the saved core package, the other runs the dependency rules when a manifest changes. A runner script picks the package, and tooling tests cover the runner and the hook definitions. | [`core-focused-tests.json`](../../.kiro/hooks/core-focused-tests.json), [`forbidden-deps-check.json`](../../.kiro/hooks/forbidden-deps-check.json), [`core-focused-tests.mjs`](../../scripts/hooks/core-focused-tests.mjs), [`hook-core-tests.test.mjs`](../../scripts/tests/hook-core-tests.test.mjs). The runner was run by hand once: exit 0, 102 tests, 4.6 s |

## Timeline (UTC)

- First recorded spec task execution: 2026-12-01 01:34.
- Property-test runs recorded: 2026-12-01 03:53 to 15:20.
- Benchmark run: 2026-12-01 13:40.
- Last recorded task execution: 2026-12-02 01:44.

The earliest recorded activity falls inside the submission period (October 30 to December 4, 2026). [TO CONFIRM: the owner attests that no code predates 2026-10-30, and declares any reused code.]

## Limits of this evidence

- The repository has no commits yet. Git history cannot show the order of changes.
- `tasks.meta.json` (published only in sanitized form) records that tasks were executed. It does not record which lines a person wrote or edited.
- `executionHistory` includes task keys that remain unchecked in `tasks.md`. Treat the history as an activity log, not as proof of completion.
- The history does not record the Kiro surface (IDE, CLI or web) for earlier sessions. [TO CONFIRM: surfaces used.]
- The hooks were created after the other artifacts and become active at the next session start. The repository holds no record of a hook firing inside Kiro.
- Chat transcripts are not included. They can contain prompts and internal context, and the repository keeps prompts out of `.kiro`.
- The judging rules as summarized by a secondary source ask for a description of how Kiro was used. This file is the basis for that description. The official rules text must be checked before submission.
