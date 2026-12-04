# Implementation Plan: FiscalBridge AI

## Overview

Implementation language: TypeScript (strict, ESM) on Node.js 24, as fixed by the design. The plan follows the critical path first: foundation, then the FB-02 financial engine (contracts, money, importers, reconciliation-core, state machine, synthetic data, portability, benchmark), then the application layer with in-memory persistence, the anomaly-analysis package, the Next.js web app, and the verification gate with docs and hooks. P1 work (PostgreSQL, group matching, manual pairing) comes last and is fully optional.

Conventions for every task:
- Each fast-check property test lives in its own file under the package's `test/properties/` (for example `p10-no-reuse.prop.test.ts`), uses the shared `fcConfig` (≥100 runs, `FC_SEED`), and is tagged `Feature: fiscalbridge-ai, Property {n}: {text}`.
- Any counterexample found becomes a named regression unit test recorded RED before the fix and GREEN after (Req 18.3).
- Root `package.json` script names are all declared in task 1.2; later tasks create the script files they point to instead of editing the root `package.json`.

## Tasks

- [x] 1. Project foundation
  - [x] 1.1 Create Kiro steering files
    - `.kiro/steering/product.md` (problem, P0/P1 scope, out-of-scope list, demo-only and synthetic-data positioning)
    - `.kiro/steering/tech.md` (Node 24, TS strict, npm workspaces, Next.js 16, React 19, Tailwind, Zod v4, Vitest, fast-check, Playwright; excluded: Kubernetes, microservices, Redis)
    - `.kiro/steering/structure.md` (package graph, allowed edges table, repository layout from the design)
    - `.kiro/steering/financial-invariants.md` with the non-negotiable rules: no JavaScript `number`/`parseFloat`/`toFixed` for money (bigint minor units only); `reconciliation-core` and `financial-contracts` stay pure (no `fetch`, `node:*`, `process.env`, `Date.now`, zero-arg `new Date()`, `Math.random`); no access to any other project, private product or path outside the workspace; synthetic `DEMO-` data only; no secrets in code, logs or `.kiro`; RED→GREEN for every counterexample; no PASS claim without captured output of an actual execution; AI explains and never decides
    - _Requirements: 19.1, 2.1, 4.9, 4.10, 12.3, 17.8, 18.3, 18.6_

  - [x] 1.2 Initialize repository root
    - Run `git init -b master` (no commits)
    - Root `package.json`: `"private": true`, `"type": "module"`, `"license": "Apache-2.0"`, `engines.node >=24`, workspaces `packages/*`, `apps/*`, `examples`; declare scripts `verify`, `dep:check`, `typecheck`, `lint`, `build`, `test:unit`, `test:prop`, `test:int`, `test:e2e`, `portability`, `bench`, `demo:gen`, `openapi:gen`, `scan:secrets`, `license:check`, `examples:run`, `inventory`
    - `.gitignore` (node_modules, dist, `.next`, coverage, `.env*` except `.env.example`), `.editorconfig`, Apache-2.0 `LICENSE`, minimal `README.md` stub, `.env.example` with placeholder values only (`AI_MODE`, `AI_REAL_PROVIDER_ENABLED`, `FISCALBRIDGE_LLM_*`, `AI_TIMEOUT_MS`, `AI_MAX_OUTPUT_TOKENS`, `AI_GLOBAL_*`, `DATABASE_URL`)
    - Run `npm install` so `package-lock.json` exists for commit
    - _Requirements: 1.1, 17.8, 19.7, 19.8_

  - [x] 1.3 Configure TypeScript, Vitest, fast-check and ESLint
    - `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`, ES2023 target, NodeNext modules), root `tsconfig.json` with project references
    - `vitest.config.ts` with projects `unit`, `prop`, `int` (globs `**/*.test.ts`, `**/*.prop.test.ts`, `**/*.int.test.ts`, including root `tests/`)
    - `test-support/fc-config.ts`: `numRuns ≥ 100`, seed from `FC_SEED` with fixed default, prints seed and counterexample path on failure
    - `eslint.config.js` (typescript-eslint strict, no-floating-promises)
    - _Requirements: 18.2_

  - [x] 1.4 Create package skeletons
    - `packages/financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis`, `reconciliation-application`, `reconciliation-persistence`, plus `examples/` workspace
    - Each `package.json`: `"license": "Apache-2.0"`, `"type": "module"`, single `exports` entry `"." → ./dist/index.js` with types, workspace `dependencies` only on allowed upstream packages
    - Each `tsconfig.json`: `composite: true`, `references` only to allowed upstream packages; `src/index.ts` placeholder
    - Add references to root `tsconfig.json`
    - _Requirements: 1.1, 1.2, 1.6, 1.7, 19.7_

  - [x] 1.5 Implement dependency-rule and forbidden-API gates
    - `.dependency-cruiser.cjs`: one `forbidden` rule per allowed-edge violation, `next`/`react`/`react-dom`/`apps/web` outside `apps/web`, DB drivers/ORMs outside `reconciliation-persistence`, LLM SDKs or endpoint URLs outside the OpenAI_Compatible_Adapter module, `no-circular`
    - `scripts/scan-forbidden-apis.mjs` (ts-morph AST): purity APIs in core/contracts; `parseFloat`/`Number.parseFloat`/`toFixed` in contracts, core, importers, application and `apps/web` amount formatting module; LLM endpoint URL literals outside the adapter
    - Wire `dep:check` to run both
    - _Requirements: 1.2, 1.3, 1.4, 2.1, 4.10_

  - [ ]* 1.6 Write unit tests for the gate scripts
    - Fixture files that violate each rule; assert non-zero exit and the rule name in output
    - _Requirements: 1.2, 1.3, 1.4, 2.1, 4.10_

- [x] 2. financial-contracts: money and versioned contracts
  - [x] 2.1 Implement Money module and Currency_Table
    - `src/money.ts`: `Money`, `add`, `sub`, `neg`, `abs`, `cmp`, `isZero` returning `Result` with `CURRENCY_MISMATCH` on different currency or scale; `formatMinorUnits` and canonical decimal-string parse using bigint only
    - `src/currency-table.ts`: default table COP 2, USD 2, EUR 2, JPY 0, KWD 3; `Scale` 0–4; table factory validated once per process
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 4.6, 4.9_

  - [x] 2.2 Write property test for Money arithmetic exactness
    - **Property 3: Money arithmetic exactness**
    - **Validates: Requirements 4.3, 4.7**

  - [x] 2.3 Write property test for Money currency and scale guard
    - **Property 2: Money currency and scale guard**
    - **Validates: Requirements 4.4**

  - [x] 2.4 Write property test for Money format/parse round-trip
    - **Property 4: Money format/parse round-trip**
    - Include Scale 0 and Scale 3 and values above 2^53 minor units
    - **Validates: Requirements 4.8**

  - [x] 2.5 Implement Zod contract schemas, validator and hashing helpers
    - `src/schemas/*.ts`: one Zod v4 schema per contract in Req 3.1; `MoneyCodec` (bigint ↔ base-10 string, JSON number → `MINOR_UNITS_NOT_STRING`); `contractVersion` literal on top-level contracts with pre-check → `UNSUPPORTED_CONTRACT_VERSION`; `YYYY-MM-DD` with real-calendar check; ISO UTC timestamps; separate enums Row_Status, Match_Status, Movement_Status, Anomaly_Type
    - `src/validate.ts`: `validate(schema, input)` → typed value or issues `{ path, code, message }`
    - `src/hash.ts`: pure TypeScript SHA-256 (no `node:` imports) and canonical JSON with sorted keys, used for Movement_ID, Match/Anomaly IDs and Evidence_Hash
    - Export everything from `src/index.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 4.2, 8.1, 2.1_

  - [ ]* 2.6 Write property test for contract JSON round-trip
    - **Property 1: Contract JSON round-trip**
    - **Validates: Requirements 3.7**

  - [ ]* 2.7 Write unit tests for validators and hashing
    - `UNSUPPORTED_CONTRACT_VERSION`, `MINOR_UNITS_NOT_STRING`, `2026-02-30`, 29 February in leap and non-leap years, SHA-256 known-answer vectors
    - _Requirements: 3.3, 3.4, 3.5, 4.2, 18.4_

- [x] 3. Checkpoint - Ensure all tests pass
  - Run `npm run dep:check`, `npm run typecheck`, `npm run test:unit` and `npm run test:prop`; ensure all tests pass, ask the user if questions arise.

- [x] 4. reconciliation-importers: CSV import and safe export
  - [x] 4.1 Implement CSV decoding, RFC 4180 parser and file-level guards
    - `src/csv/decode.ts`: fatal UTF-8 decode, strip leading BOM; `FILE_TOO_LARGE` (>2 MB), `INVALID_ENCODING`
    - `src/csv/parse.ts`: RFC 4180 quoting with `,` `;` or tab; first non-empty row is header; `CSV_MALFORMED`, `EMPTY_FILE`, `TOO_MANY_ROWS` (>5,000); `HEADER_INVALID` for empty or duplicate (trim + case-fold) headers; works on in-memory bytes only
    - _Requirements: 5.1, 5.8, 5.22, 17.7_

  - [x] 4.2 Implement Format_Profile amount and date parsing
    - `src/format/amount.ts`: design §3.2 `parseAmount` algorithm (40-char limit, optional leading `-`, ungrouped or 1–3 + 3-digit groups, configured decimal only, 15 integer digits, `PRECISION_EXCEEDS_SCALE`), bigint composition
    - `src/format/date.ts`: `YYYY-MM-DD`, `DD/MM/YYYY`, `MM/DD/YYYY` with calendar validation
    - `FORMAT_PROFILE_INVALID` when decimal equals thousands separator
    - _Requirements: 5.4, 5.5, 5.15, 4.9_

  - [x] 4.3 Implement Import_Profiles and Column_Mapping proposal
    - `src/profile.ts`: Default_Bank_Profile (Signed_Column, Invert_Sign false, credit inflow when switched), Default_Ledger_Profile (Debit_Credit_Columns, debit inflow), empty type lists; documented synonym list per canonical field; `proposeProfileAndMapping`
    - `MAPPING_INCOMPLETE` per layout; `IMPORT_PROFILE_INVALID` for empty or overlapping type lists; profile fingerprint (canonical JSON of semantic fields, excluding name)
    - _Requirements: 5.2, 5.3, 5.17, 5.19_

  - [x] 4.4 Implement row normalization, sign conventions and Row_Errors
    - `src/normalize.ts`: Signed_Amount per Amount_Layout and Sign_Convention, Direction, Account_Scope_ID, Normalized_Reference (NFKD, strip marks, uppercase, `[A-Z0-9]`), Original_Values stored literally (no evaluation of `= + - @`), Original_Amount_Text, Original_Reference
    - Row_Error table of Req 5.7 with fixed precedence of Req 5.21; filled-cell rule of Req 5.16; `AMOUNT_ZERO`; `CURRENCY_UNSUPPORTED`; `DUPLICATE_EXTERNAL_ID` on all sharing rows
    - `toMovementId(source, fileHash, profileFingerprint, rowNumber)` per design §3.11
    - _Requirements: 5.6, 5.7, 5.9, 5.16, 5.18, 5.21, 4.11_

  - [x] 4.5 Implement `importCsv` orchestration
    - `src/import.ts`: compose decode → parse → profile checks → rows; `DUPLICATE_ROW` warnings; Import_Result counts (total = accepted + rejected) and file content hash; validate output with contracts; wrap so no input ≤2 MB throws
    - Export public API from `src/index.ts`
    - _Requirements: 5.10, 5.12, 5.14, 3.6_

  - [ ]* 4.6 Write property test for importer robustness
    - **Property 7: Importer robustness**
    - **Validates: Requirements 5.14**

  - [ ]* 4.7 Write property test for normalization idempotence
    - **Property 6: Normalization idempotence**
    - **Validates: Requirements 5.13**

  - [ ]* 4.8 Write property test for sign-convention CSV round-trip
    - **Property 8: Sign-convention CSV round-trip**
    - Cover every Amount_Layout and Invert_Sign true
    - **Validates: Requirements 5.20**

  - [ ]* 4.9 Write property test for deterministic row-error precedence
    - **Property 9: Deterministic row-error precedence**
    - **Validates: Requirements 5.21**

  - [x] 4.10 Write importer boundary unit tests
    - Zero amount, maximum amount, 40- and 41-char amount text, amounts above 2^53, negatives, Scale 0 and Scale 3, each date format, `1.234` with decimal `,` and no thousands, `1,23` with thousands `,`, each Amount_Layout and Sign_Convention, every Req 5 error code, mixed currencies, unbalanced quotes, ragged rows, BOM, empty file
    - _Requirements: 18.4, 5.7, 5.8_

  - [x] 4.11 Implement safe CSV export
    - `src/export.ts` `exportCsv`: Default_Format_Profile, one row per movement with the columns of Req 13.1; single-quote prefix on text cells starting with `=`, `+`, `-`, `@`, tab or CR; amount columns `^-?\d+(\.\d+)?$` from bigint, never prefixed
    - _Requirements: 13.1, 13.3, 4.12_

  - [ ]* 4.12 Write property test for export formula-injection neutralization
    - **Property 26: Export formula-injection neutralization**
    - **Validates: Requirements 13.3**

  - [ ]* 4.13 Write property test for export CSV round-trip
    - **Property 27: Export CSV round-trip**
    - **Validates: Requirements 13.5**

- [x] 5. reconciliation-core: deterministic engine (FB-02)
  - [x] 5.1 Implement Rule_Config defaults and input guards
    - `src/config.ts`: `DEFAULT_RULE_CONFIG` (tolerance 3, R3 auto-accept false, max candidates 20, bps unset, Fee_Keywords, per-currency limits table; missing currency → 0)
    - `validateRuleConfig` against the Currency_Table passed in engine options → `RULE_CONFIG_INVALID`; repeated Movement_ID → `DUPLICATE_MOVEMENT_ID`
    - _Requirements: 6.12, 6.13, 6.14_

  - [x] 5.2 Implement candidate indexes
    - `src/indexes.ts`: `byAmount`, `byRef`, `byDirectionRef`, sorted date buckets for ±Date_Tolerance_Days window scans, duplicate-signature and reference-collision indexes, all keyed within `(currency, accountScopeId)`; key-sorted iteration for order independence; no bank × ledger full scan
    - _Requirements: 22.5, 6.1, 6.20_

  - [x] 5.3 Implement pre-pass anomaly detection
    - `src/prepass.ts`: Potential_Duplicate, Reference_Collision (not all members of one Potential_Duplicate), Currency_Mismatch (equal non-empty reference, different currency, no Match)
    - _Requirements: 6.6, 6.7, 6.18_

  - [x] 5.4 Implement rules R1–R4 with reciprocity, ambiguity and candidate cap
    - `src/rules.ts`: priority R1 → R4 over eligible movements only; reciprocal-unique pair → Match with rule Confidence_Level and status; ≥2 candidates → Ambiguous_Match Anomaly, one Pending_Review Match per distinct recorded pair, exclusion from lower rules; cap at Max_Candidates_Per_Movement ordered by Movement_ID with total count; R4 always Pending_Review plus Amount_Difference Anomaly; bps check with integer arithmetic
    - Auto_Reconciled guard of Req 6.17 (downgrade to Pending_Review for duplicate/collision/ambiguity membership)
    - `src/evidence.ts` (rule ID and version, Movement_IDs, references with Reference_Match_Kind, Date_Difference_Days, Amount_Difference only when equal currency) and `src/ids.ts` (hash of rule ID or Anomaly_Type plus sorted Movement_IDs)
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.10, 6.17, 6.19, 6.20_

  - [x] 5.5 Implement classification, Movement_Status, summary totals and `reconcile`
    - `src/classify.ts`: Possible_Bank_Fee (negative bank amount, |amount| ≤ Fee_Max_Amount, normalized Fee_Keyword), then Unmatched_Bank/Ledger_Movement
    - `src/status.ts`: exported `deriveMovementStatus` (Rejected, Superseded, Reversed ignored) and `computeSummary` per currency (counts, totals, reconciled, pending, rate half-up to one decimal with integer arithmetic, `N/A` when bank count is 0, counts per Anomaly_Type)
    - `src/reconcile.ts` pure entry point with engine and Rule_Config versions; outputs sorted by ID; export from `src/index.ts`
    - _Requirements: 6.8, 6.9, 6.11, 6.15, 11.2, 11.3, 4.5_

  - [x] 5.6 Create shared engine generators
    - `test/arbitraries.ts`: repeated references, references differing only in normalization-removed characters, identical amounts, opposite Directions with equal references, mixed currencies, different Account_Scope_IDs, amounts above 2^53 minor units
    - _Requirements: 7.13_

  - [x] 5.7 Write property test for no reuse
    - **Property 10: No reuse**
    - **Validates: Requirements 7.1**

  - [x] 5.8 Write property test for no auto-approval of ambiguity
    - **Property 11: No auto-approval of ambiguity**
    - **Validates: Requirements 7.2**

  - [x] 5.9 Write property test for safe auto-reconciliation
    - **Property 12: Safe auto-reconciliation**
    - **Validates: Requirements 7.3, 7.10, 6.17**

  - [x] 5.10 Write property test for determinism
    - **Property 13: Determinism**
    - **Validates: Requirements 7.4**

  - [ ]* 5.11 Write property test for permutation invariance
    - **Property 14: Permutation invariance**
    - **Validates: Requirements 7.5**

  - [ ]* 5.12 Write property test for identity
    - **Property 15: Identity**
    - **Validates: Requirements 7.6**

  - [ ]* 5.13 Write property test for amount conservation
    - **Property 16: Amount conservation**
    - **Validates: Requirements 7.7**

  - [x] 5.14 Write property test for totals consistency
    - **Property 17: Totals consistency**
    - **Validates: Requirements 7.8, 11.2, 11.3**

  - [ ]* 5.15 Write property test for evidence conservation
    - **Property 18: Evidence conservation**
    - **Validates: Requirements 7.9, 6.10**

  - [x] 5.16 Write property test for ambiguity non-bypass
    - **Property 19: Ambiguity non-bypass**
    - **Validates: Requirements 7.11, 6.2**

  - [ ]* 5.17 Write property test for bounded candidates
    - **Property 20: Bounded candidates**
    - **Validates: Requirements 7.12, 6.19**

  - [ ]* 5.18 Write unit tests for rule examples and engine errors
    - One example per R1–R4, Currency_Mismatch, Possible_Bank_Fee, 21-candidate cap, `RULE_CONFIG_INVALID`, `DUPLICATE_MOVEMENT_ID`, rate rounding and `N/A`
    - _Requirements: 6.1, 6.6, 6.8, 6.13, 6.14, 6.19, 11.3_

  - [x] 5.19 Write `reconciliation-core` README
    - Rule precedence, per-rule conditions, exclusion of ambiguous movements, candidate cap, Auto_Reconciled conditions, public API
    - _Requirements: 6.22, 19.5_

- [x] 6. Match state machine and reversal
  - [x] 6.1 Implement pure Match_Status transition module
    - `packages/reconciliation-core/src/transitions.ts` `applyDecision(result, { kind, matchId })`: allowed transitions only, else `INVALID_TRANSITION`; `MOVEMENT_ALREADY_RECONCILED`; `MATCH_NOT_FOUND`; supersede siblings with `supersededBy`; on reverse keep Match and Evidence and restore superseded Matches whose movements are free; recompute Movement_Status and summary; never alter amounts or create movements
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6, 8.8, 8.9, 9.3, 9.7_

  - [x] 6.2 Write property test for state invariant under decision sequences
    - **Property 21: State invariant under decision sequences**
    - **Validates: Requirements 8.7**

  - [ ]* 6.3 Write unit tests for supersede and restore scenarios
    - Approve with siblings, reverse Auto_Reconciled, reverse Manually_Reconciled with restore, transitions out of Rejected and Reversed
    - _Requirements: 8.3, 8.5, 8.9_

- [x] 7. Synthetic data, cross-package exactness, portability and benchmark
  - [x] 7.1 Implement the seeded Demo_Generator
    - `scripts/demo-generator/`: explicit seeded PRNG; fictitious company, `DEMO-` account and tax IDs; ≥3 cases each R1–R4 and ≥2 cases each of the anomaly types and Validation_Error rows of Req 12.2; bank CSV in Signed_Column, ledger CSV in Debit_Credit_Columns; writes `fixtures/demo/bank.csv`, `ledger.csv`, `expected-results-manifest.json` (expected values written from the generator's own case construction, not from running the engine) and copies the CSVs to `apps/web/public/samples/`
    - _Requirements: 12.1, 12.2, 12.3, 12.7, 12.6_

  - [x] 7.2 Write demo manifest conformance tests
    - `tests/integration/demo-manifest.int.test.ts`: two runs with one seed are byte-identical; importing with default profiles and reconciling with the default Rule_Config equals the manifest (Row_Errors, Matches, Movement_Status, Anomaly_Types)
    - _Requirements: 12.1, 12.4_

  - [x] 7.3 Write property test for exact value preservation
    - **Property 5: Exact value preservation (no floating point)**
    - `tests/properties/p05-exact-value.prop.test.ts`: import → reconcile → aggregate → serialize → export with amounts above 2^53
    - **Validates: Requirements 4.12, 4.2, 4.9**

  - [x] 7.4 Implement the portability test
    - `scripts/portability-test/`: own `package.json` installing only packed tarballs of `financial-contracts` and `reconciliation-core`; Node 24 script reconciles a fixture with an amount above 2^53 and asserts the expected result; asserts no `next`, `react`, `pg`, ORM or LLM SDK in the installed tree; builds the two packages with `tsc -b` without `apps/web`
    - _Requirements: 2.2, 1.6_

  - [x] 7.5 Implement the Benchmark_Runner
    - `scripts/benchmark-runner/`: seeded 5,000 × 5,000 scenarios Typical, Repeated_References, Identical_Amounts, Large_Ambiguity; 2 warm-up + 10 measured runs; median, p95, peak heap; CPU model, cores, memory, OS, Node version, commit hash, seed; PASS when every median ≤ 5 s, else FAIL with values and non-zero exit; writes a JSON and Markdown result file
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 6.16_

- [x] 8. Checkpoint - Ensure all tests pass
  - Run `npm run dep:check`, `npm run typecheck`, `npm run test:unit`, `npm run test:prop`, `npm run test:int`, `npm run portability` and `npm run bench`; ensure all tests pass, ask the user if questions arise.

- [x] 9. reconciliation-application use cases and in-memory persistence
  - [x] 9.1 Define Ports and deterministic test implementations
    - `packages/reconciliation-application/src/ports.ts`: `ClockPort`, `IdGeneratorPort`, `ImportResultRepo`, `RunRepo` (atomic expected-version save), `ManualDecisionRepo`, `ExplanationRepo`, `IdempotencyRepo`, `AuditLogRepo` (append/read, session-scoped delete only), `SessionRepo`; contracts types and TS built-ins only
    - `src/testing/`: `FixedClock` (advanceable) and `SequentialIdGenerator`
    - _Requirements: 1.8, 15.1, 15.5, 16.3_

  - [x] 9.2 Implement the In_Memory_Adapter
    - `packages/reconciliation-persistence/src/in-memory/`: Maps keyed by Demo_Session ID (and Run ID for run data); version check plus all writes of one operation applied atomically; Capacity_Limits (100 sessions, 500,000 movements, configurable) → `CAPACITY_EXCEEDED` leaving data unchanged
    - Package README: data lost on restart, not durable enterprise storage, single process, no distributed guarantees
    - _Requirements: 15.2, 15.3, 15.4, 15.7, 14.2, 14.9, 8.13_

  - [x] 9.3 Write the shared adapter contract test suite
    - `packages/reconciliation-persistence/test/contract/` exported as a reusable suite factory; run against In_Memory_Adapter: session filtering, atomic version-checked writes, append-only audit, capacity
    - _Requirements: 15.2, 15.3, 16.3, 14.2_

  - [x] 9.4 Implement session use cases
    - `createSession`, `touchSession`, TTL sweeper using `ClockPort` (24 h default) deleting all session data including explanations, idempotency and audit, then one deletion audit record; `deleteSessionData` with the same behavior and Req 16.1 fields only
    - _Requirements: 14.1, 14.5, 14.6, 14.9, 16.1, 16.2_

  - [x] 9.5 Implement `importMovements` use case
    - Calls `importCsv`; same content + source + profile + Account_Scope_ID returns the existing Import_Result; 20-import limit → `SESSION_LIMIT_EXCEEDED`; capacity check; audit on success and failure
    - _Requirements: 5.11, 14.7, 14.9, 16.1, 3.6_

  - [x] 9.6 Implement run creation and query use cases
    - `createRun`: `ACCOUNT_SCOPE_MISMATCH`, immutable copies of Import_Results, `reconcile`, Run_Version 0, Idempotency_Key replay or `IDEMPOTENCY_KEY_CONFLICT`, 20-run limit, audit
    - `queryResults`: dashboard summary and timeline per date, movement table with search, filters, sorting and 50-row pages, match detail with both movements and decision history, pending movements with Reversal history; all values precomputed for the UI
    - _Requirements: 6.21, 14.4, 14.7, 15.6, 11.2, 11.3, 11.4, 11.6, 8.10, 9.4, 1.5_

  - [x] 9.7 Implement approve, reject and reverse use cases
    - Guard order: Idempotency_Key (same payload → original outcome; different → `IDEMPOTENCY_KEY_CONFLICT`) → expected Run_Version (`VERSION_CONFLICT`) → reason 1–500 chars after trim (`REASON_INVALID`) → `applyDecision`; Run_Version + 1; atomic save; Manual_Decision with actor hash and Clock_Port timestamp; audit; per-run async mutex
    - _Requirements: 8.3, 8.4, 8.8, 8.11, 8.12, 8.13, 9.1, 9.2, 9.5, 9.7, 9.8, 16.1_

  - [x] 9.8 Implement `exportRun` use case
    - CSV via `exportCsv` and JSON via contracts serialization with decisions applied; audit
    - _Requirements: 13.1, 13.2, 16.1_

  - [x] 9.9 Write property test for concurrency single-winner
    - **Property 22: Concurrency single-winner**
    - **Validates: Requirements 8.14**

  - [ ]* 9.10 Write unit tests for application error paths
    - Idempotent replay, key conflict, version conflict, reason bounds, session limits, TTL expiry with `FixedClock`, re-import dedupe
    - _Requirements: 9.2, 9.5, 8.11, 9.8, 14.5, 14.7, 5.11_

- [x] 10. Checkpoint - Ensure all tests pass
  - Run `npm run dep:check`, `npm run typecheck`, `npm run test:unit`, `npm run test:prop` and `npm run test:int`; ensure all tests pass, ask the user if questions arise.

- [x] 11. anomaly-analysis: explanations, AI guardrails and wiring
  - [x] 11.1 Implement deterministic explanations
    - `packages/anomaly-analysis/src/deterministic.ts`: one template per Anomaly_Type from Evidence only (summary, verified facts, Review_Actions, uncertainty), source `Deterministic`
    - _Requirements: 10.1_

  - [ ]* 11.2 Write property test for deterministic explanation stability
    - **Property 23: Deterministic explanation stability**
    - **Validates: Requirements 10.1**

  - [x] 11.3 Implement LLM_Provider port, prompt builder and Mock_LLM_Provider
    - `src/llm-port.ts`; `src/prompt.ts` sending only Anomaly_Type, rule ID, Evidence, normalized fields and imported text truncated to 200 chars inside untrusted-data delimiters; `src/mock-provider.ts` deterministic, no network, with configurable faulty responses for tests
    - _Requirements: 10.2, 10.4, 10.5_

  - [x] 11.4 Implement the relational Explanation validator
    - `src/validate-explanation.ts` in order: schema → `SCHEMA_INVALID`; citations outside Evidence → `CITATION_INVALID`; Review_Action outside list → `REVIEW_ACTION_INVALID`; facts, Amount_Difference, Date_Difference_Days, statuses, echoed Anomaly_Type or rule ID differing from the Reconciliation_Result → `EVIDENCE_MISMATCH`; monetary tokens not equal to a Signed_Amount, absolute Signed_Amount or Amount_Difference in Evidence → `UNSUPPORTED_AMOUNT`
    - _Requirements: 10.5, 10.6, 10.14, 10.15, 3.6_

  - [x] 11.5 Implement the AI_Explainer
    - `src/ai-explainer.ts`: cache keyed by Demo_Session ID, Evidence_Hash, provider, model, prompt version; session quota 20 → `AI_QUOTA_EXCEEDED`; Global_AI_Limits (per minute, concurrent, daily calls, daily tokens) → `AI_GLOBAL_LIMIT_REACHED`; timeout (`PROVIDER_TIMEOUT`) and error (`PROVIDER_ERROR`) fallbacks; source `AI` or `Simulated_AI`; clock injected
    - _Requirements: 10.7, 10.10, 10.11, 10.20, 10.8_

  - [ ]* 11.6 Write property test for AI evidence and amount validation
    - **Property 25: AI evidence and amount validation**
    - **Validates: Requirements 10.14, 10.15**

  - [ ]* 11.7 Write property test for AI injection resistance
    - **Property 24: AI injection resistance**
    - Corpus fixture `test/fixtures/prompt-injection.txt`
    - **Validates: Requirements 10.13**

  - [ ]* 11.8 Write unit tests for every fallback code
    - One test per Fallback_Reason_Code, cache hit without provider call, cache isolation across sessions
    - _Requirements: 10.6, 10.7, 10.10, 10.11, 10.20_

  - [x] 11.9 Wire the explanation use case into the Application_Layer
    - `requestExplanation` in `reconciliation-application`: session and run scoping, ExplanationRepo cache, audit; read-only (no status, amount or movement changes)
    - _Requirements: 10.8, 10.10, 14.2, 16.1_

  - [x] 11.10 Write the session isolation integration test
    - `tests/integration/session-isolation.int.test.ts`: two concurrent sessions run the demo; neither can read the other's imports, runs, decisions or Explanations
    - _Requirements: 14.8, 14.2, 14.3_

- [x] 12. apps/web: Next.js app, HTTP API and screens
  - [x] 12.1 Scaffold the Next.js 16 app and design system
    - `apps/web` with Next.js 16 App Router, React 19, Tailwind; design tokens ("Ledger Dusk" palette, Space Grotesk / Inter / IBM Plex Mono, 4 px spacing, logo) documented in `apps/web/DESIGN_TOKENS.md`
    - `src/i18n/en.json` message catalog and `t()` helper; `src/format/amount.ts` locale grouping over `formatMinorUnits` output (no float); status/anomaly badge component with distinct color, icon and label; root layout with footer notice
    - _Requirements: 11.7, 11.9, 11.10, 11.13, 1.5_

  - [x] 12.2 Implement the OpenAI_Compatible_Adapter
    - `apps/web/src/server/ai/openai-adapter.ts` (`server-only`): chat completions via `fetch`, no tools or web access, `AI_MAX_OUTPUT_TOKENS` default 800, `AI_TIMEOUT_MS` default 15,000; reads only `FISCALBRIDGE_LLM_BASE_URL`, `FISCALBRIDGE_LLM_MODEL`, `FISCALBRIDGE_LLM_API_KEY`
    - _Requirements: 10.9, 10.18, 1.3_

  - [x] 12.3 Implement the composition root and AI_Mode selection
    - `apps/web/src/server/composition.ts`: In_Memory_Adapter, system clock, crypto ID generator (≥128-bit session IDs), Currency_Table; `AI_MODE` parsing (default `deterministic`); Mock_LLM_Provider only in `simulated`; `real` only with `AI_REAL_PROVIDER_ENABLED=true` and all `FISCALBRIDGE_LLM_*` and `AI_GLOBAL_*` set, else `deterministic` and log `AI_REAL_PROVIDER_NOT_CONFIGURED`; logger emitting only Req 16.1 fields and error codes
    - _Requirements: 10.2, 10.3, 10.16, 10.17, 14.1, 16.2_

  - [x] 12.4 Write OpenAI_Compatible_Adapter tests against a local stub
    - Local HTTP stub server; network guard that fails the test when a connection targets a non-local host; assert request has no tools, respects max tokens, timeout and error mapping
    - _Requirements: 10.19, 10.7, 10.9_

  - [x] 12.5 Implement request boundary: proxy, headers, limits and errors
    - `apps/web/src/proxy.ts`: session cookie (HttpOnly, SameSite=Lax, Secure in production), CSP with `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`
    - `src/server/http/`: in-memory token buckets (60 req/min, 5 explanation req/min) → 429 `RATE_LIMIT_EXCEEDED`; body > 2 MB + 64 KB → 413 `PAYLOAD_TOO_LARGE`; 400 with codes and field paths and no stack trace; uniform 404 for missing and foreign resources; 429/503 mapping for session and capacity limits
    - _Requirements: 14.1, 14.3, 14.7, 14.9, 17.2, 17.3, 17.4, 17.6_

  - [x] 12.6 Implement HTTP API route handlers
    - `app/api/**/route.ts` for every endpoint in design §9; Zod validation of body, query and path; files handled in memory; export file names from Run ID plus fixed suffix
    - _Requirements: 3.6, 9.7, 12.5, 13.4, 17.2, 17.7_

  - [x] 12.7 Generate OpenAPI 3.1 and write the conformance test
    - `scripts/openapi-gen.mjs` using `z.toJSONSchema` → `docs/openapi/openapi.json`; `apps/web/test/openapi-conformance.int.test.ts` validating responses of every endpoint against the document
    - _Requirements: 17.1_

  - [x] 12.8 Build landing, instant demo, import and configuration screens
    - `/` with notice and "Try instant demo"; `/import/bank` and `/import/ledger` with mapping, Format_Profile, Amount_Layout, Sign_Convention, currency and Account_Scope_ID editors plus sample downloads and Row_Error display; `/configure` with all Rule_Config fields and inline validation issues; empty state when no run exists
    - _Requirements: 11.1, 11.5, 11.8, 11.13, 5.2, 12.5, 12.6_

  - [x] 12.9 Build dashboard, reconciled, pending and anomaly screens
    - `/dashboard` per-currency figures and timeline; `/reconciled`; `/pending` with freed movements and Reversal history; `/anomalies`; shared movement table (search, filters, sort, 50-row pages) fed by `queryResults`
    - _Requirements: 11.1, 11.2, 11.4, 11.6, 11.7, 8.10, 1.5_

  - [x] 12.10 Build match detail, manual review, export and data deletion
    - `/matches/[matchId]` with both movements, Evidence and decision history; explanation panel with source label and separate facts, hypotheses with uncertainty and recommendations; "Simulated AI" banner in `simulated` mode; `/review` approve, reject, reverse with reason and reversal confirmation step; `/export` CSV and JSON; "Delete my data"; text rendered escaped only
    - _Requirements: 9.4, 9.6, 10.12, 11.1, 11.14, 13.4, 14.6, 17.5_

  - [x] 12.11 Write the Playwright main-flow E2E test
    - Production build with `AI_MODE=simulated`: landing → instant demo (dashboard visible within 5 s of click) → anomaly center → explanation with "Simulated AI" label → approve, reject and reverse → export; assert downloaded CSV against the manifest with decisions applied
    - _Requirements: 18.5, 12.5, 10.12_

  - [x] 12.12 Write XSS and security header E2E tests
    - XSS payload corpus in CSV fields must not execute script; assert CSP, `nosniff` and `Referrer-Policy` on page and API responses
    - _Requirements: 17.5, 17.6_

  - [x]* 12.13 Write accessibility and responsive E2E tests
    - axe on every screen (zero serious or critical), keyboard reachability with visible focus, 375 px and 1440 px without horizontal scroll
    - _Requirements: 11.11, 11.12_

- [x] 13. Checkpoint - Ensure all tests pass
  - Run `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:unit`, `npm run test:prop`, `npm run test:int` and `npm run test:e2e`; ensure all tests pass, ask the user if questions arise.
  - Evidence (FB-CERT-01, `npm run verify` run `20261203T052150Z`, after `npm ci`): typecheck, lint and build exit 0; unit 1,315 passed (74 files); property 24 passed (12 files); integration 89 passed (8 files); Playwright 68 passed. Logs in `reports/verify/20261203T052150Z/`.

- [x] 14. Verification gate, audits, docs and Kiro hooks
  - [x] 14.1 Implement runnable examples
    - `examples/` scripts for `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis` and `reconciliation-application` with In_Memory_Adapter; no `apps/web` imports; `scripts/run-examples.mjs` executes each
    - _Requirements: 2.3_

  - [x] 14.2 Implement secrets scan, license check and inventory
    - `scripts/secrets-scan.mjs` over the repository including `.kiro`; `license-allowlist.json` and `scripts/license-check.mjs`; `scripts/inventory.mjs` writing `docs/dependency-license-inventory.md` from the installed tree
    - _Requirements: 18.1, 19.1, 19.6_

  - [x] 14.3 Implement the `npm run verify` orchestrator
    - `scripts/verify.mjs`: after `npm ci`, run in order dependency rules, typecheck, lint, build, unit, property, integration, portability, security, E2E, benchmark, `npm audit --audit-level=high`, secrets scan, license check, plus examples; stop with non-zero exit on the first failure; save each gate's output under `reports/verify/`
    - _Requirements: 18.1, 18.6, 2.3_

  - [x] 14.4 Add Docker Compose deployment for the Web_App
    - `apps/web/Dockerfile` (Node 24, standalone build), `compose.yaml` service `fiscalbridge-web` with isolated names and port, `docs/deployment.md`
    - _Requirements: 19.10_

  - [x] 14.5 Write README and integration documentation
    - `README.md`: problem, features, architecture diagram, ≤5-command quick start, verification, synthetic-data disclaimer, AI_Mode description, real AI disabled until owner authorization, single-process limitation, Apache-2.0 statement
    - Per-package README with public API; `docs/module-inventory.md`; `docs/integration/erp-integration-blueprint.md` (generic, no private product names, no certified-compatibility claim)
    - _Requirements: 19.3, 19.4, 19.5, 10.21, 8.13, 15.4_
    - Evidence (FB-CERT-01): READMEs of all six packages (`financial-contracts`, `reconciliation-importers`, `anomaly-analysis` and `reconciliation-application` added; `reconciliation-core` and `reconciliation-persistence` existing), `docs/module-inventory.md` added, blueprint reviewed (no private product names, no certified-compatibility claim), README status and verification sections rewritten from run `20261203T052150Z`.

  - [x] 14.6 Write hackathon and benchmark documentation
    - `docs/hackathon/kiro-development-evidence.md` (only Kiro features actually used, linked to artifacts), `devpost.md`, `video-script.md` (≤3 min, required story order), `secrets-ip-audit.md` (publication status: not authorized); `docs/benchmarks/engine-benchmark.md` copied from an actual Benchmark_Runner run; PASS statements only with captured output from `reports/verify/`
    - _Requirements: 19.2, 19.8, 19.9, 22.6, 18.6_
    - Evidence (FB-CERT-01): `docs/benchmarks/engine-benchmark.md` copied from the benchmark gate of run `20261203T052150Z` (PASS; Large_Ambiguity median 4,655 ms) with the failing pre-optimization run (10,024 ms, `reports/fb-cert-01/verify-run-2.txt`) and the engine change that fixed it; `secrets-ip-audit.md` updated with the reviewed findings (publication still not authorized); devpost, video script and Kiro evidence drafts kept from FB-DOC-01.

  - [x] 14.7 Create Kiro hooks without loops
    - `.kiro/hooks/core-focused-tests.json`: PostFileSave on `packages/(financial-contracts|reconciliation-core)/src/` runs the package's unit and property tests
    - `.kiro/hooks/forbidden-deps-check.json`: PostFileSave on `package.json` or `.dependency-cruiser.cjs` runs `npm run dep:check`
    - Command actions only run checks and write no files, so they cannot retrigger themselves
    - _Requirements: 19.1, 1.2, 1.3_

- [x] 15. Final checkpoint - Ensure all tests pass
  - Run `npm run verify` and keep the captured outputs; ensure all tests pass, ask the user if questions arise.
  - Evidence (FB-CERT-01): after `npm ci`, `npm run verify` run `20261203T052150Z` passed all 17 gates (`reports/verify/20261203T052150Z/summary.md`). Earlier runs in the same session failed and were fixed RED→GREEN: `20261203T030007Z` (tooling: pinned license-review list) and `20261203T030559Z` (benchmark: Large_Ambiguity 10,024 ms). Docker image rebuilt and smoke-tested (`reports/fb-cert-01/docker-smoke-2.txt`) with `compose.bridge.yaml`, because the default network could not be created on this machine (`reports/fb-cert-01/docker-up.txt`).
  - Requirements amended in FB-CERT-01: 14.1 (lazy session creation), 14.5 and glossary (Web_App Session_TTL default 30 minutes, configurable), new 14.10 (capacity recovery with an activity protection window) and 14.11 (process-wide and trusted-proxy per-client session limits).

- [ ] 16. P1 extensions (optional, only after every P0 gate passes)
  - [ ]* 16.1 Implement the PostgreSQL_Adapter
    - `packages/reconciliation-persistence/src/postgres/`: versioned idempotent migrations, `NUMERIC(38,0)` minor units with currency and scale, parameterized queries, Demo_Session ID in every table and filter, version check and writes in one transaction
    - _Requirements: 20.3, 20.4, 20.5, 20.6, 20.8_

  - [ ]* 16.2 Add PostgreSQL to Docker Compose and the composition root
    - `compose.yaml` service `fiscalbridge-postgres` (PostgreSQL 18, own named volume, host port 55432 via env var); composition root uses PostgreSQL_Adapter only when `DATABASE_URL` is set
    - _Requirements: 20.2, 20.7_

  - [ ]* 16.3 Run the shared adapter contract suite against PostgreSQL 18
    - Includes migration re-apply no-op and cross-process concurrency check
    - _Requirements: 20.1, 20.3, 20.8_

  - [ ]* 16.4 Implement group matching in the engine
    - Behind the `groupMatching` flag: one movement equals the exact sum of 2–5 movements of the other source (same currency, Direction, Account_Scope_ID, date window), Pending_Review, bounded by Max_Candidates_Per_Movement
    - _Requirements: 21.1_

  - [ ]* 16.5 Write property tests for group matching
    - Re-run Properties 10–20 with group matching enabled, applied to Movement_Groups
    - _Requirements: 21.3_

  - [ ]* 16.6 Implement manual pairing
    - `pairMovements` use case (kind `pair`, rule ID `MANUAL`, ID from MANUAL + sorted Movement_IDs + Idempotency_Key, Amount_Difference Evidence, `MANUAL_PAIR_INVALID`), HTTP endpoint and review UI
    - _Requirements: 21.2, 21.4_

  - [ ]* 16.7 Write unit tests for manual pairing
    - Valid pair, non-Unmatched movement, currency, Direction and Account_Scope_ID mismatches
    - _Requirements: 21.2, 21.4_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every P1 task is optional.
- The core financial property tests stay required: Properties 2, 3, 4 and 5 (money exactness), 10 (no reuse), 11 (no auto-approval of ambiguity), 12 (safe auto-reconciliation), 13 (determinism), 17 (totals consistency), 19 (ambiguity non-bypass), 21 (state invariant) and 22 (concurrency).
- Verification-gate tests required by Req 18 (boundary suite, adapter contract suite, manifest conformance, session isolation, local-stub adapter test, main-flow E2E, XSS and header tests) are also required.
- Each task references requirement clauses for traceability; checkpoints run the real test commands.
- A PASS claim in any document requires captured output from an actual execution (Req 18.6).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["1.5"] },
    { "id": 4, "tasks": ["1.6", "2.1"] },
    { "id": 5, "tasks": ["2.2", "2.3", "2.4", "2.5"] },
    { "id": 6, "tasks": ["2.6", "2.7"] },
    { "id": 7, "tasks": ["3"] },
    { "id": 8, "tasks": ["4.1", "5.1"] },
    { "id": 9, "tasks": ["4.2", "5.2"] },
    { "id": 10, "tasks": ["4.3", "5.3"] },
    { "id": 11, "tasks": ["4.4", "5.4"] },
    { "id": 12, "tasks": ["4.5", "5.5"] },
    { "id": 13, "tasks": ["4.6", "4.7", "4.8", "4.9", "4.10", "4.11", "5.6", "5.19"] },
    { "id": 14, "tasks": ["4.12", "4.13", "5.7", "5.8", "5.9", "5.10", "5.11", "5.12", "5.13", "5.14", "5.15", "5.16", "5.17", "5.18", "6.1"] },
    { "id": 15, "tasks": ["6.2", "6.3", "7.1"] },
    { "id": 16, "tasks": ["7.2", "7.3", "7.4", "7.5"] },
    { "id": 17, "tasks": ["8"] },
    { "id": 18, "tasks": ["9.1"] },
    { "id": 19, "tasks": ["9.2", "9.4"] },
    { "id": 20, "tasks": ["9.3", "9.5"] },
    { "id": 21, "tasks": ["9.6"] },
    { "id": 22, "tasks": ["9.7"] },
    { "id": 23, "tasks": ["9.8", "9.9", "9.10"] },
    { "id": 24, "tasks": ["10"] },
    { "id": 25, "tasks": ["11.1"] },
    { "id": 26, "tasks": ["11.2", "11.3"] },
    { "id": 27, "tasks": ["11.4"] },
    { "id": 28, "tasks": ["11.5"] },
    { "id": 29, "tasks": ["11.6", "11.7", "11.8", "11.9"] },
    { "id": 30, "tasks": ["11.10"] },
    { "id": 31, "tasks": ["12.1"] },
    { "id": 32, "tasks": ["12.2"] },
    { "id": 33, "tasks": ["12.3", "12.4"] },
    { "id": 34, "tasks": ["12.5"] },
    { "id": 35, "tasks": ["12.6"] },
    { "id": 36, "tasks": ["12.7", "12.8"] },
    { "id": 37, "tasks": ["12.9"] },
    { "id": 38, "tasks": ["12.10"] },
    { "id": 39, "tasks": ["12.11", "12.12", "12.13"] },
    { "id": 40, "tasks": ["13"] },
    { "id": 41, "tasks": ["14.1", "14.2", "14.4", "14.7"] },
    { "id": 42, "tasks": ["14.3", "14.5"] },
    { "id": 43, "tasks": ["14.6"] },
    { "id": 44, "tasks": ["15"] },
    { "id": 45, "tasks": ["16.1", "16.4"] },
    { "id": 46, "tasks": ["16.2", "16.3", "16.5"] },
    { "id": 47, "tasks": ["16.6"] },
    { "id": 48, "tasks": ["16.7"] }
  ]
}
```
