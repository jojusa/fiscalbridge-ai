# Module inventory

Every module of the six domain packages, the Web_App and the tooling, with its layer and allowed dependencies. Line counts are from the FB-CERT-01 candidate (2026-12-02) and exclude tests. The dependency rules are enforced by `npm run dep:check` (dependency-cruiser and an AST scan for forbidden APIs) and by per-package `tsconfig` project references.

> Demo with synthetic data. Not production financial software.

## Layers

| Layer | Packages | May depend on | Forbidden |
|---|---|---|---|
| Domain (pure) | `financial-contracts`, `reconciliation-core` | `zod`, `@noble/hashes`; core also `financial-contracts` | `fetch`, any `node:` module, `process.env`, `Date.now`, zero-argument `new Date()`, `Math.random`, Next.js, React, DB drivers, LLM SDKs |
| Domain services | `reconciliation-importers`, `anomaly-analysis` | `financial-contracts` | Same as above, plus no LLM endpoint URL |
| Application | `reconciliation-application` | the four packages above, `zod` | Framework, DB and LLM code; time and randomness only through `ClockPort` and `IdGeneratorPort` |
| Infrastructure | `reconciliation-persistence` | `financial-contracts`, `reconciliation-application` | Only package allowed a DB driver (P1, none in P0) |
| Delivery and composition | `apps/web` | every package | The only composition root and the only place for `next`, `react`, `react-dom` and the OpenAI_Compatible_Adapter |
| Examples | `examples/` | every domain package | `apps/web` |

## financial-contracts (domain, 1,958 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts` | 268 | Public entry |
| `result.ts` | 26 | `Result`, `ok`, `err` |
| `currency-table.ts` | 97 | Currency_Table and Scales |
| `money.ts` | 126 | bigint Money arithmetic, decimal parsing and formatting |
| `validate.ts` | 133 | `validate`, `serializeContract`, `parseContractJson` |
| `hash.ts` | 120 | Canonical JSON and SHA-256 helpers (`@noble/hashes`) |
| `schemas/primitives.ts` | 193 | IDs, dates, timestamps, Money codecs |
| `schemas/enums.ts` | 146 | Closed vocabularies |
| `schemas/movement.ts` | 69 | Bank and ledger movements |
| `schemas/import.ts` | 137 | Import_Profile, Import_Result, Row_Error |
| `schemas/rule-config.ts` | 51 | Rule_Config |
| `schemas/reconciliation.ts` | 138 | Reconciliation_Result, Match, Anomaly, Evidence |
| `schemas/run.ts` | 125 | Run, Manual_Decision, export |
| `schemas/explanation.ts` | 51 | Explanation |
| `schemas/llm.ts` | 49 | LLM port payloads |
| `schemas/records.ts` | 190 | Session, audit, idempotency, import and explanation records |
| `schemas/issue.ts`, `schemas/versioned.ts` | 39 | Coded issues, versioned envelope |

## reconciliation-core (domain, 2,403 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts` | 43 | Public entry |
| `reconcile.ts` | 129 | `reconcile` pipeline |
| `config.ts` | 183 | Rule_Config defaults and validation |
| `input-guards.ts` | 23 | Unique Movement_ID guard |
| `indexes.ts` | 376 | Hash and day-bucket candidate indexes (no bank × ledger scan) |
| `prepass.ts` | 339 | Potential_Duplicate, Reference_Collision, Currency_Mismatch |
| `rules.ts` | 490 | R1 → R4, ambiguity, candidate cap, Auto_Reconciled guard |
| `classify.ts` | 129 | Possible_Bank_Fee and unmatched classification |
| `evidence.ts` | 130 | Evidence builders |
| `ids.ts` | 35 | Content-derived Match and Anomaly IDs |
| `dates.ts` | 43 | Integer calendar-day arithmetic |
| `status.ts` | 240 | Movement_Status and per-currency summary |
| `transitions.ts` | 243 | `applyDecision`: Match_Status state machine |

## reconciliation-importers (domain service, 1,866 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts` | 78 | Public entry |
| `import.ts` | 188 | `importCsv` pipeline, duplicate-row warnings |
| `csv/decode.ts` | 63 | UTF-8 decoding, 2 MB limit |
| `csv/parse.ts` | 209 | RFC 4180 parser, 5,000-row limit |
| `format/amount.ts` | 113 | Amount text → bigint minor units |
| `format/date.ts` | 68 | Date formats, real calendar days |
| `format/format-profile.ts` | 19 | Format_Profile check |
| `profile.ts` | 415 | Import_Profiles, column proposal, fingerprint |
| `normalize.ts` | 453 | Normalization, Movement_ID, Row_Errors |
| `export.ts` | 260 | Export CSV, formula-injection neutralization |

## anomaly-analysis (domain service, 2,667 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts` | 92 | Public entry |
| `deterministic.ts` | 455 | Deterministic Explanation from Evidence |
| `evidence-reader.ts` | 228 | Citable facts |
| `prompt.ts` | 362 | Prompt with truncated, delimited untrusted text |
| `llm-port.ts` | 62 | `LlmProvider` port |
| `mock-provider.ts` | 341 | Mock_LLM_Provider (Simulated AI) |
| `ai-explainer.ts` | 406 | Cache, quota, timeout, validation, fallback |
| `validate-explanation.ts` | 331 | Schema, citation, action and evidence checks |
| `amount-claims.ts` | 233 | Amount claims in model text checked against Evidence |
| `global-ai-limits.ts` | 157 | Process-wide AI limits |
| `response-schema.ts` | n/a | Strict Structured Outputs schema of the model response (FB-AI-REAL-01; added after the FB-CERT-01 line counts) |

## reconciliation-application (application, 3,688 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts` | 187 | Public entry |
| `ports.ts` | 316 | Persistence, clock and ID ports |
| `use-cases/session.ts` | 300 | Create, touch, sweep, reclaim, delete |
| `use-cases/import-movements.ts` | 279 | Import with dedupe and session limit |
| `use-cases/create-run.ts` | 325 | Run creation with idempotency |
| `use-cases/decide-match.ts` | 436 | Approve, reject, reverse with versioning and idempotency |
| `use-cases/keyed-mutex.ts` | 44 | Per-run serialization |
| `use-cases/query-input.ts` | 141 | Query schemas |
| `use-cases/query-results.ts` | 1,032 | Dashboard, tables, details |
| `use-cases/dashboard-indicators.ts` | 111 | Chart indicators in basis points |
| `use-cases/export-run.ts` | 198 | CSV and JSON export |
| `use-cases/request-explanation.ts` | 190 | Explanation use case |
| `use-cases/clone.ts` | 13 | Structured copies |
| `testing/*` | 119 | `FixedClock`, `SequentialIdGenerator` |

## reconciliation-persistence (infrastructure, 705 lines)

| Module | Lines | Content |
|---|---:|---|
| `index.ts`, `in-memory/index.ts` | 25 | Public entry |
| `in-memory/adapter.ts` | 518 | In_Memory_Adapter for every port, atomic commits, Capacity_Limits |
| `in-memory/data.ts` | 114 | Deep copies and size estimates |
| `in-memory/limits.ts` | 71 | Capacity_Limits (100 sessions, 500,000 movements, 256 MiB, 1,000 retained deletion records) |
| `in-memory/instant.ts` | 24 | Comparable instant keys |

The shared adapter contract suite is in the package tests; P1 will run it against PostgreSQL.

## apps/web (delivery and composition)

| Area | Modules | Content |
|---|---|---|
| Composition root | `src/server/composition.ts`, `src/server/session-policy.ts`, `src/server/logger.ts` | Wires adapters, AI_Mode, session policy, allowlisted logging |
| HTTP boundary | `src/proxy.ts`, `src/server/http/*` | Proxy (CSP nonce, session forwarding), `withApi` (CSRF, body limits, sessions, rate limits, errors), cookies, security headers, client address for per-client limits |
| API handlers | `src/app/api/**/route.ts`, `src/server/api/*`, `src/server/api/openapi/*` | 18 API paths and the OpenAPI 3.1 document |
| AI adapter | `src/server/ai/openai-adapter.ts`, `src/server/ai/synthetic-data-policy.ts`, `src/server/demo-samples.ts` | OpenAI_Compatible_Adapter for reasoning models (off unless the owner enables real mode, see `docs/ai-real.md`); the policy that lets only the committed synthetic samples reach a real model |
| Pages and UI | `src/app/**/page.tsx`, `src/components/**`, `src/client/*`, `src/forms/*`, `src/format/*`, `src/i18n/*`, `src/design/*` | Screens; render use case outputs, no Money arithmetic or status derivation |
| E2E | `e2e/*.spec.ts` | Main flow, security, accessibility, layout and keyboard |

## Tooling and tests

| Path | Content |
|---|---|
| `scripts/verify.mjs` | 17-gate verification orchestrator |
| `scripts/scan-forbidden-apis.mjs`, `.dependency-cruiser.cjs` | Boundary checks |
| `scripts/portability-test/` | Packs the domain packages and imports them outside the workspace |
| `scripts/benchmark-runner/`, `scripts/demo-generator/` | Benchmark and synthetic data with Expected_Results_Manifest |
| `scripts/secrets-scan.mjs`, `scripts/license-check.mjs`, `scripts/inventory.mjs`, `scripts/lib/*` | Secrets, licenses, inventory |
| `scripts/publication.mjs`, `scripts/lib/publication-core.mjs` | Published file set, privacy scan, sanitized public evidence (FB-RELEASE-PREP-01) |
| `scripts/image-inventory.mjs` | Inventory of the Docker image: packages, licenses, forbidden components (sharp, libvips) |
| `scripts/run-examples.mjs`, `examples/src/*` | Five runnable public-API examples |
| `tests/integration/` | Cross-package integration (manifest conformance, session isolation) |
| `test-support/` | Shared fast-check configuration |
