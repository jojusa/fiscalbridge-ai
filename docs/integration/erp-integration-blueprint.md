# ERP integration blueprint

> **Draft, generic guidance.** FiscalBridge AI is a demo with synthetic data. Nothing here claims certified compatibility with any accounting or ERP product, and no connector exists. The text says what the repository contains today, what was verified, and where an adopter has to build something.

The domain packages are framework-free, so a separate product can adopt them one way: the host imports FiscalBridge packages, and no FiscalBridge package imports the host. The packages are marked `private` and are not published. Publishing the repository is not authorized, so adoption today means working inside this repository or packing the packages with `npm pack`, as the portability test does.

## 1. Reusable modules

| Package | What it gives a host | Runtime dependencies | Entry point |
|---|---|---|---|
| `@fiscalbridge/financial-contracts` | Zod schemas of every contract, exact `Money` (bigint minor units), `MoneyCodec` and `MinorUnitsCodec` (bigint to base-10 string), Currency_Table, canonical JSON and SHA-256 hashing helpers, `Result<T, Code>` | `zod`, `@noble/hashes` | `src/index.ts` |
| `@fiscalbridge/reconciliation-core` | `reconcile(bank, ledger, ruleConfig)`: the deterministic engine (rules R1 to R4, anomalies, evidence, candidate caps), `applyDecision` (the Match_Status state machine), `computeSummary`, Rule_Config defaults and validation | contracts | `src/index.ts` |
| `@fiscalbridge/reconciliation-importers` | `importCsv` with explicit Import_Profiles, `proposeProfileAndMapping`, amount and date parsing, Row_Errors, `exportCsv` (formula-injection safe), `toMovementId` | contracts | `src/index.ts` |
| `@fiscalbridge/anomaly-analysis` | `explainDeterministic`, the AI_Explainer with its validators and guardrails, the `LlmProvider` port, a Mock_LLM_Provider, Global_AI_Limits | contracts | `src/index.ts` |
| `@fiscalbridge/reconciliation-application` | Use cases (sessions, import, run creation, queries, approve, reject, reverse, export, explanation), the persistence ports, dashboard indicators, deterministic `FixedClock` and `SequentialIdGenerator` under `testing` | the four packages above, `zod` | `src/index.ts` |
| `@fiscalbridge/reconciliation-persistence` | `createInMemoryAdapter` (P0), capacity limits. The PostgreSQL adapter is P1 and does not exist yet | contracts, application | `src/index.ts` |

Facts checked in the repository:

- None of the six packages imports a Node.js built-in (`node:` or bare) in its non-test sources. The forbidden-API scan (`npm run dep:check`) enforces this for contracts and core, and `reconciliation-core` and `financial-contracts` also avoid `fetch`, `process.env`, `Date.now`, `new Date()` and `Math.random`.
- The portability test (`npm run portability`) packs contracts and core, installs them in an empty consumer project, and reconciles a fixture above 2^53 minor units. Last result: PASS, 23 checks, installed tree limited to the two packages, `@noble/hashes` and `zod`.
- Only `apps/web` depends on Next.js, React and the HTTP layer. Only `reconciliation-persistence` may depend on a database driver. Only the OpenAI-compatible adapter in `apps/web` may name an LLM endpoint.
- Node.js 24 or later, ESM only, TypeScript with `strict`.
- Apache-2.0.

Allowed imports between packages (`dep:check` fails on anything else): contracts import nothing; core, importers and anomaly-analysis import contracts; application imports those four; persistence imports contracts and application.

## 2. Contracts

- **One schema source.** Zod schemas are the single source of truth. Types come from `z.infer`, and the OpenAPI 3.1 document `docs/openapi/openapi.json` is generated from the same schemas (`npm run openapi:gen`).
- **Versioned.** Contracts carry `contractVersion` (`CONTRACT_VERSION`). A host should reject a payload with a version it does not know.
- **Exact amounts.** `Money` is `{ minorUnits: bigint, currency, scale }`. JSON carries minor units as base-10 strings, and a JSON number in a minor-units field is rejected with `MINOR_UNITS_NOT_STRING`. Arithmetic between two currencies or scales returns `CURRENCY_MISMATCH` and no value; there are no exchange rates.
- **Errors are values.** Domain functions return `Result<T, Code>` with stable string codes. Expected conditions do not throw.
- **Dates and times.** Dates are `YYYY-MM-DD` strings. Timestamps are ISO 8601 UTC strings that come from `ClockPort`.
- **Content-derived IDs.** Movement, Match and Anomaly IDs come from SHA-256 of canonical JSON, so the same input gives the same IDs in any process.
- **Original values stay.** Original_Amount_Text, Original_Reference and the original CSV values are stored next to the normalized ones.

## 3. APIs

### Library API

The use cases take their ports as the first argument and return `Result`:

```ts
const adapter = createInMemoryAdapter();                       // persistence ports
const deps = { imports: adapter.imports, audit: adapter.audit, clock, ids };
const imported = await importMovements(deps, { sessionId, source: "bank", bytes, profile, accountScopeId });
const run = await createRun(runDeps, { sessionId, bankImportId, ledgerImportId, idempotencyKey });
const done = await approveMatch(decisionDeps, { sessionId, runId, matchId, reason, expectedRunVersion, idempotencyKey });
```

Ports a host provides or replaces:

| Port | Purpose |
|---|---|
| `SessionRepo`, `ImportResultRepo`, `RunRepo`, `ManualDecisionRepo`, `IdempotencyRepo`, `ExplanationRepo`, `AuditLogRepo` (grouped as `PersistencePorts`) | Storage. Every state change checks the Idempotency_Key first, then the expected Run_Version, then writes all records atomically or none, and increments Run_Version by 1 |
| `ClockPort` | Time. The only source of timestamps |
| `IdGeneratorPort` | Session and record IDs |
| `LlmProvider` | Optional text generation for explanations. The real provider is disabled until the owner authorizes it |

### HTTP API

`apps/web` exposes 19 operations, documented in `docs/openapi/openapi.json` (OpenAPI 3.1, 1.0.0) and tested against it: config defaults and validation, instant demo, import and profile proposal, runs, matches, movements, pending, anomalies, dashboard, decisions, explanations, export and session deletion. The API is cookie-session based and made for the bundled UI. See section 7 for what a host must add.

### Examples

`npm run examples:run` compiles and runs five examples with no network:

| Example | Shows |
|---|---|
| `exact-money.ts` | Money above 2^53, string codec, `CURRENCY_MISMATCH` |
| `import-row-errors.ts` | Row_Errors with codes; accepted plus rejected equals total rows |
| `reconcile-demo.ts` | Import and engine against the Expected_Results_Manifest |
| `explain-anomalies.ts` | Deterministic and simulated explanations, fallback with a reason code, result unchanged |
| `in-memory-review-session.ts` | Use cases and the In_Memory_Adapter end to end: import, run, approve, replay, stale version refused, reverse, export, delete |

## 4. Dependencies and environment

- Runtime: Node.js 24 or later. No native modules in the domain packages.
- Third-party runtime dependencies of the domain packages: `zod` 4 and `@noble/hashes` 2 only.
- `apps/web` adds Next.js 16, React 19, Tailwind CSS and self-hosted fonts. A host that only needs the domain packages does not need any of them.
- Configuration comes only from environment variables listed in `.env.example`. Domain packages read none; the composition root in `apps/web/src/server/composition.ts` reads them and passes values in.
- One process, memory only: P0 data is lost on restart, and concurrency control holds inside one Node.js process.

## 5. Adaptation to PostgreSQL (P1, not implemented)

Guidance only. The package `reconciliation-persistence` is the only place allowed to depend on a database driver.

1. Implement the seven repository ports against PostgreSQL 18. The shared adapter contract suite under `packages/reconciliation-persistence/test/contract` is written to run against any adapter; passing it is the acceptance test. Task 16.3 adds a cross-process concurrency check for PostgreSQL, which does not exist yet.
2. Store minor units as `NUMERIC(38,0)`, never `BIGINT` or floating point, with `currency` and `scale` beside each amount. Amounts above 2^53 must come back unchanged.
3. Put the session or tenant key in every table, primary key and filter, and use parameterized queries only.
4. One transaction per state-changing operation: check the Idempotency_Key, check Run_Version, write all records, increment the version. Make the Idempotency_Key unique per scope so a duplicate request cannot win twice.
5. Keep the audit log append-only. Reversal keeps the Match, its Evidence and earlier decisions.
6. Use versioned, idempotent migrations. Re-applying a migration must change nothing.
7. Enable it only when `DATABASE_URL` is set; the in-memory adapter stays the default. The planned Compose service is `fiscalbridge-postgres` on host port 55432.

The Currency_Table is fixed per process and the Max_Active_Sessions, Max_Stored_Movements and stored-bytes limits belong to the in-memory adapter. A database adapter needs its own capacity policy.

## 6. Multi-company

- **Reconciliation scope.** `Account_Scope_ID` identifies the account being reconciled. A run needs the bank and ledger imports to have the same scope (`ACCOUNT_SCOPE_MISMATCH` otherwise), and auto-reconciliation requires equal scope on both movements. One company with several bank accounts therefore uses one scope per account.
- **Isolation.** The isolation boundary in P0 is the Demo_Session. Every query and write takes the session ID, and a missing or foreign resource answers the same "not found". A host with several companies can map one company (or one company and user) to one session key, or add a tenant column and key prefix in its own persistence adapter.
- **Limits that remain.** Currency_Table and Rule_Config defaults are per process. Per-company rule sets are possible because `createRun` takes a Rule_Config, but nothing stores or manages them.
- **Nothing is shared between companies.** Idempotent re-import is keyed by file hash, profile fingerprint, scope and source inside one session.

## 7. Authentication and authorization

Not implemented. P0 has anonymous cookie sessions (HttpOnly, SameSite=Lax, Secure in production), CSRF checks on writes, rate limits per session and per process (plus per client behind a trusted proxy), and inactivity expiry (30 minutes by default). There are no user accounts, roles or permissions.

For a host:

- Authenticate and authorize in front of FiscalBridge (the host's gateway or middleware), then call the use cases with a session or tenant key the host derives from the authenticated principal.
- Audit records and Manual_Decisions carry `actor` as a SHA-256 hex value. Today the use cases compute it from the session ID (`sessionActorHash`). To record a real user, add an `actor` input to the decision use cases and pass a hash of the user ID. This is a small change, but it is a change in the application package.
- Map permissions to use cases: reading (queries, export), deciding (approve, reject, reverse), importing, deleting data.
- Never accept an unauthenticated explanation request in a deployment with real AI: explanations have their own rate limit and a daily budget (`AI_GLOBAL_*`).

## 8. Internationalization

- Domain packages return stable codes, never display text. Messages live in the UI catalog `apps/web/src/i18n/en.json`, read through `t(key, params)`. Error and warning codes map to `code.<CODE>` messages.
- The interface is English only. The catalog is built for another language: `t()` takes a `Locale`, `SUPPORTED_LOCALES` lists the available ones, and every user-visible string already goes through `t()`. To add Spanish, add `es.json` with the same keys, register it in the catalog map, add `"es"` to `SUPPORTED_LOCALES`, and add a test that both files have the same keys and the same placeholders (this test does not exist yet).
- File formats are explicit rather than inferred: each Import_Profile carries a Format_Profile (decimal and thousands separators, date format) and an Amount_Layout and Sign_Convention. Files with decimal commas or `DD/MM/YYYY` dates are handled by choosing the profile, not by locale detection.
- Display grouping of amounts happens in `apps/web/src/format/amount.ts`, on the decimal string, with no floating point. A locale-aware version belongs there.

## 9. Integration with accounting systems

What exists is file exchange. Nothing writes to an accounting system.

- **In.** Export bank and ledger movements from the accounting system as CSV. Describe the columns with an Import_Profile (`proposeProfileAndMapping` suggests one from the header row). Debit and credit columns, signed amounts and direction columns are supported through Amount_Layout and Sign_Convention.
- **Out.** `exportRun` produces a CSV or JSON file named from the Run ID. CSV columns: `source, movement_id, external_id, account_scope_id, date, original_amount_text, normalized_amount, direction, currency, original_reference, normalized_reference, description, movement_status, match_id, match_status, counterpart_movement_id, rule_id, amount_difference, anomaly_types, latest_manual_decision`. Text cells that could start a formula are neutralized. `EXPORT_REIMPORT_MAPPING` re-imports an export.
- **Join key.** Keep the accounting system's own record ID in `External_ID`; it is exported unchanged beside the content-derived `movement_id`.
- **Idempotency.** Send a new Idempotency_Key (UUID) per logical request and reuse it only to retry the same request. A replay returns the stored result and changes nothing.
- **Amount differences.** Approving a match with a non-zero Amount_Difference changes no amount and creates no adjusting movement. If the host wants an adjusting entry, the host creates it from the exported data, under its own rules.
- **Out of scope here:** e-invoicing, tax authority integration, any ERP connector, bank connections, automatic bookkeeping, currency conversion.

## 10. Limits to state when proposing adoption

- Demo grade: synthetic data only, in-memory, single process, no durability.
- No authentication or authorization, no user model.
- PostgreSQL adapter, group matching and manual pairing are P1 and do not exist.
- The packages are not published and have no semantic-versioning promise (`0.0.0`).
- Real AI is off until the owner authorizes provider, model, key and budget. Explanations never change a match, an amount or a movement.
- No compatibility with any named accounting product has been tested or is claimed.

## 11. Adoption checklist

1. Run `npm ci`, `npm run build`, `npm run examples:run` and `npm run portability` and keep the output.
2. Decide the tenant key and where authentication happens (section 7).
3. Implement or choose the persistence adapter, and run the adapter contract suite against it (section 5).
4. Write Import_Profiles for each source file layout, and test them with files that contain bad rows. Accepted plus rejected rows must equal total rows.
5. Decide the Rule_Config per company and the review process for Pending_Review matches.
6. Add the audit actor (section 7) and the message catalog for the target language (section 8).
7. Define how exported results return to the accounting system (section 9).
