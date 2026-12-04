# FiscalBridge AI

> **Status: private, pre-release.** This repository is not authorized for publication.

> **Demo with synthetic data. Not production financial software.**

FiscalBridge AI reconciles a bank statement against a company ledger. Accountants do this by hand today. The app imports both CSV files through explicit import profiles, applies matching rules in a fixed order, flags anomalies with the evidence behind each one, lets a reviewer approve, reject, or reverse matches, and exports the result.

The core rule: **the deterministic engine decides; the AI layer only explains.** An explanation is a read-only annotation. It never changes a match, an amount, or a status.

FiscalBridge AI was developed with Kiro for the Kiroween 2026 hackathon, Frankenstein category.

## What it does

1. **Import.** Each CSV file is read with a format profile and an import profile. Rows that fail validation become visible row errors. No valid row is dropped silently.
2. **Reconcile.** Four rules run in order: `R1_EXACT`, `R2_REFERENCE`, `R3_AMOUNT_DATE`, `R4_AMOUNT_DIFFERENCE`. Automatic reconciliation needs the same currency, amount, direction and account on both sides, and exactly one candidate on each side. An equal reference alone never reconciles automatically. `R4` matches always go to review.
3. **Detect anomalies.** The engine reports ambiguous matches, amount differences, currency mismatches, possible bank fees, potential duplicates, reference collisions, and unmatched movements. Each anomaly carries its evidence.
4. **Explain.** Each anomaly gets a plain-language explanation. The default explainer is deterministic. A simulated mode and an optional real-provider adapter also exist (see [AI modes](#ai-modes)).
5. **Review.** A reviewer approves, rejects, or reverses a match with a reason. Each decision carries an idempotency key and an expected run version, so a repeated request replays the original outcome. Reversal keeps the earlier decisions.
6. **Export.** The run exports to CSV. Text cells that start with spreadsheet formula characters are neutralized.

## Status

What the repository contains, what the FB-CERT-01 certification run recorded, and what is outside P0.

### Implemented in this repository

- Six domain packages, each with one public entry point (`src/index.ts`), plus the web app, examples and scripts.
- Exact money: bigint minor units, a currency table with fixed scales, and no floating-point amounts.
- CSV import with profiles, row errors and file limits: 2 MiB per file, 5,000 data rows, 40 characters of amount text.
- Deterministic engine R1 to R4 with candidate caps, an anomaly pre-pass, classification and totals.
- Match state machine with approve, reject and reverse, optimistic run versions and idempotency keys.
- Run export to CSV.
- Explanations: deterministic by default, a labeled simulated mode, and a real-provider adapter that stays disabled unless configured.
- Next.js 16 web app: landing, instant demo, imports, configuration, dashboard, reconciled, pending, anomalies, match detail, review, export and data deletion.
- HTTP API with 18 paths, described by an OpenAPI 3.1 document in `docs/openapi/openapi.json`.
- In-memory demo sessions with capacity limits.
- Synthetic demo generator with an expected-results manifest, a benchmark runner and a portability test script.
- Docker packaging: `apps/web/Dockerfile`, `compose.yaml` and [`docs/deployment.md`](docs/deployment.md). Non-root user, health check, resource limits, explicit listening address.
- Five runnable examples in `examples/src` (`npm run examples:run`), including explanations and a complete review session on the in-memory adapter.
- Verification gate `npm run verify` (17 gates), secrets scan, license check against an allowlist, dependency inventory, and Kiro hooks in `.kiro/hooks`.
- Accessibility tests with axe-core (development dependency of `apps/web`) and XSS and security-header end-to-end tests.

### Certified in the FB-CERT-01 run (2026-12-02 evening local time, 2026-12-03 UTC)

`npm ci` followed by `npm run verify` passed all 17 gates in run `20261203T052150Z`. The result of every gate is in [`docs/evidence/fb-cert-01/verify-summary.md`](docs/evidence/fb-cert-01/verify-summary.md), a sanitized copy of the run summary. The original logs stay on the maintainer's machine in `reports/verify/20261203T052150Z` (git-ignored). The FB-CERT-01 working evidence is in [`docs/evidence/fb-cert-01`](docs/evidence/fb-cert-01).

| Gate | Result |
|---|---|
| Dependency rules | PASS: 589 modules, no violations; forbidden-API scan clean |
| Typecheck, lint, build | PASS |
| Unit tests | PASS: 1,315 tests in 74 files |
| Tooling tests (`scripts/`) | PASS: 82 tests in 5 files |
| Property tests (fast-check) | PASS: 24 tests in 12 files |
| Integration tests (including concurrency) | PASS: 89 tests in 8 files |
| Portability | PASS: 23 checks |
| Security tests | PASS: 9 tests |
| Playwright E2E (Chromium) | PASS: 68 tests (main flow, security, accessibility with axe, layout and keyboard) |
| Benchmark | PASS: every median at most 5 s; Large_Ambiguity 4,655 ms (see [Benchmark](#benchmark)) |
| `npm audit --audit-level=high` | PASS: 0 vulnerabilities |
| Secrets scan | PASS: 0 open findings, 5 synthetic test values allowlisted by file, line and fingerprint |
| License check | PASS: 222 installed packages, 0 failing |
| Inventory | PASS |
| Examples | PASS: 5 examples |

Docker: the image built and the container reached `healthy`; an HTTP smoke test of the instant demo, seven screens, CSV export, headers, CSRF and the license files found no failure (`docs/evidence/fb-cert-01/docker-smoke-2.txt`). The default `compose.yaml` network could not be created on this machine (`all predefined address pools have been fully subnetted`), so the run used the `compose.bridge.yaml` override (see [deployment](docs/deployment.md#troubleshooting)).

### Release preparation (FB-RELEASE-PREP-01, 2026-12-03)

Changes made to the certified candidate after FB-CERT-01. No feature was added, and nothing was committed, pushed or deployed.

- **Bounded audit log.** The in-memory audit log kept one deletion record for every session ever erased, so session churn grew it without limit. It now keeps the 1,000 most recent deletion records (`maxRetainedDeletionRecords`); records of live sessions are never dropped. The failing and passing runs are in [`docs/evidence/fb-release-prep-01`](docs/evidence/fb-release-prep-01).
- **Per-client session limit.** Behind a trusted proxy an IPv6 client is counted by its /64 network, and an IPv4-mapped IPv6 address counts as the IPv4 address. Before, rotating the host part of an IPv6 address gave a new allowance each time.
- **Deployment checks.** `scripts/tests/deployment-config.test.mjs` fails when a safe default in `compose.yaml`, the Dockerfile, `.env.example` or the reverse-proxy examples is weakened (see [deployment](docs/deployment.md)).
- **Image inventory.** `scripts/image-inventory.mjs` lists the packages inside the Docker image and fails if `sharp`, `@img`, libvips or a build or test tool is present. On the rebuilt image: 9 application packages, no native add-on, none of those components.
- **Publication tooling.** `npm run publish:check` lists the exact set of files that would be published and scans it for local paths, user and host names, e-mail addresses, Kiro identifiers and private network addresses. Internal reports (`reports/`) and Kiro execution metadata (`tasks.meta.json`) are git-ignored. Sanitized public copies of the evidence are in [`docs/evidence`](docs/evidence/README.md). Specs, steering and hooks under `.kiro` are published.
`npm run verify` passed all 17 gates again on the changed candidate, run `20261203T192232Z` ([summary](docs/evidence/fb-release-prep-01/verify-summary.md), one log per gate in the same folder). A first attempt of the same day stopped at the secrets gate, because a new line in `composition.test.ts` moved two reviewed test values; the test was moved to its own file and the exceptions in `scripts/secrets-allowlist.json` stayed as certified.

| Gate | Result of run `20261203T192232Z` |
|---|---|
| Dependency rules, typecheck, lint, build | PASS (596 modules, no violations) |
| Unit tests | PASS: 1,326 tests in 75 files |
| Tooling tests (`scripts/`) | PASS: 151 tests in 8 files |
| Property tests | PASS: 24 tests in 12 files |
| Integration tests | PASS: 89 tests in 8 files |
| Portability | PASS |
| Security tests | PASS: 9 tests |
| Playwright E2E (Chromium) | PASS: 68 tests |
| Benchmark | PASS: Large_Ambiguity median 2,516.318 ms, peak heap 660.5 MiB |
| `npm audit --audit-level=high` | PASS: 0 vulnerabilities |
| Secrets scan | PASS: 0 open findings, the same 5 synthetic test values allowlisted |
| License check, inventory, examples | PASS: 222 installed packages, 0 failing; PASS; 5 examples |
### Final closing (FB-FINAL-01, 2026-12-03)

- **Audit log of live sessions is bounded.** At most 2,000 records per session and 50,000 in the process. A write that does not fit is refused, nothing is dropped, and an import, run creation or decision is stored together with its audit records, so a refused operation changes nothing. Exports and explanation requests are refused before any work. The refused records are counted. "Delete my data" always works. Requirement 16.4; failing test before the fix in [`red-audit-limits.txt`](docs/evidence/fb-final-01/red-audit-limits.txt), passing in [`green-audit-limits.txt`](docs/evidence/fb-final-01/green-audit-limits.txt) and [`green-audit-limits-int.txt`](docs/evidence/fb-final-01/green-audit-limits-int.txt).
- **`sharp` and libvips** are installed as optional build dependencies of Next.js and are not distributed: the Docker image holds neither (inventory of the final image: [`image-inventory.txt`](docs/evidence/fb-final-01/image-inventory.txt)). The owner accepted this on 2026-12-03; the notices and obligations stay in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and `scripts/license-allowlist.json`.
- **Published file set.** The four internal Spanish working documents are not published and no public file links to them. `npm run publish:check` fails if one of them enters the set or a public file refers to it.
- **Final run.** `npm run verify` passed all 17 gates, run `20261203T212551Z` ([summary](docs/evidence/fb-final-01/verify-summary.md)): 1,335 unit tests in 75 files, 153 tooling tests, 24 property tests, 93 integration tests, 68 Playwright tests, `npm audit` 0 vulnerabilities, secrets scan 0 open findings with the same 5 allowlisted synthetic values, license check 222 of 222. Benchmark: Large_Ambiguity median 3,113.674 ms (limit 5,000 ms), peak heap 660.9 MiB.
### Not part of P0

- **P1 (not started).** PostgreSQL adapter, group matching and manual pairing.
- **Publication.** Releasing the repository is the owner's decision. `npm run publish:check` verifies the file set that would be published, and [`docs/evidence`](docs/evidence/README.md) holds the sanitized evidence.

## Architecture

```mermaid
flowchart TD
    C[financial-contracts]
    E[reconciliation-core] --> C
    I[reconciliation-importers] --> C
    A[anomaly-analysis] --> C
    APP[reconciliation-application] --> C
    APP --> E
    APP --> I
    APP --> A
    P[reconciliation-persistence] --> C
    P --> APP
    W[apps/web] --> C & E & I & A & APP & P
    X[examples] --> C & E & I & A & APP & P
```

| Package | Responsibility |
|---|---|
| `financial-contracts` | Zod v4 schemas, exact `Money`, currency table, canonical JSON and SHA-256 hashing (`@noble/hashes`). |
| `reconciliation-core` | Pure engine, `reconcile(bank, ledger, ruleConfig)`. No I/O, clock or randomness. |
| `reconciliation-importers` | CSV decoding and parsing, import profiles, normalization, row errors and CSV export. |
| `anomaly-analysis` | Deterministic explanations, the `LlmProvider` port, a mock provider, prompt building and explanation validation. |
| `reconciliation-application` | Use cases for sessions, imports, runs, decisions, export and explanations, plus the ports they need. Includes deterministic clock and ID doubles for tests. |
| `reconciliation-persistence` | In-memory adapter for P0, with capacity limits and a shared contract test suite. PostgreSQL is P1. |
| `apps/web` | Next.js 16 App Router, route handlers, the composition root, the server-only AI adapter and the UI. |

Rules:

- Allowed imports are listed in `.kiro/steering/structure.md`. dependency-cruiser checks them with `npm run dep:check` (exit 0 in the FB-PACK-PORT-01 run).
- The engine and contract packages do not use Node.js modules, `fetch`, `process.env` or the system clock. This is a design rule. `scripts/scan-forbidden-apis.mjs` checks it as part of `npm run dep:check`.
- React components render use-case output. They do no money arithmetic and derive no status.
- In P0, data lives in memory inside one Node.js process. Restarting the process deletes it.

## AI modes

Set `AI_MODE` (see `.env.example`). The default is `deterministic`.

- **`deterministic` (default).** Explanations come from the deterministic explainer. No provider is called.
- **`simulated`.** A mock provider writes the explanations. The mock is not a language model. The UI labels each explanation: "Simulated AI: explanations come from a mock provider, not a real model."
- **`real`.** Uses an OpenAI-compatible adapter (preferred model `gpt-6-luna`). It runs only when `AI_REAL_PROVIDER_ENABLED` is exactly `true`, every `AI_GLOBAL_*` limit is set and valid, and the provider values are set. Otherwise the app uses `deterministic` and logs the reason. It sends only the built-in synthetic demo data, never a file a visitor imported. Limits, data policy, the controlled test and Docker steps are in [`docs/ai-real.md`](docs/ai-real.md).

Guardrails in every mode:

- Model output is validated against the reconciliation result: schema, evidence and amounts. A failed check falls back to the deterministic explanation with a reason code.
- Imported text sent to a model is truncated to 200 characters and wrapped in untrusted-data delimiters.
- No explanation can change a match, an amount or a status.

The real-provider adapter has tests against a local stub server and mocked `fetch` only; no test calls a provider. This repository contains no provider credentials. Real mode needs the owner's key, set in the environment and never written to a file under version control.

## Quick start

You need Node.js 24 or later and npm. Docker is optional.

```bash
npm ci                                     # exact versions from package-lock.json
npm run build                              # packages and the Next.js standalone build
npm run start --workspace=apps/web         # http://127.0.0.1:3000
```

Open the address, then choose **Try instant demo**. The demo loads a fictitious bank statement and ledger. A development server with reload is `npm run dev --workspace=apps/web`.

With Docker:

```bash
docker compose up --build -d               # http://127.0.0.1:3000, STATUS "healthy" after about 20 s
docker compose down
```

The server listens on `127.0.0.1` unless `FISCALBRIDGE_BIND_HOST` says otherwise, and the container publishes its port on `127.0.0.1` only. Settings, the HTTPS reverse-proxy preparation and troubleshooting are in [`docs/deployment.md`](docs/deployment.md). Copy `.env.example` for local settings; never commit the real file.

Run the examples with `npm run examples:run`.

## Verification

Commands from `package.json`. "Recorded state" is the FB-CERT-01 run `20261203T052150Z` unless stated otherwise.

| Command | Purpose | Recorded state |
|---|---|---|
| `npm run verify` | Full gate, 17 steps in order, output under `reports/verify/` (local, git-ignored) | PASS, all 17 gates |
| `npm run dep:check` | Dependency rules and forbidden-API scan | PASS |
| `npm run typecheck` | TypeScript project references and web app | PASS |
| `npm run lint` | ESLint | PASS |
| `npm run build` | Build packages and web app | PASS |
| `npm run test:unit` | Unit tests (Vitest) | 1,315 passed |
| `npm run test:prop` | Property tests (fast-check, at least 100 runs per property) | 24 passed |
| `npm run test:int` | Integration tests | 89 passed |
| `npm run test:e2e` | Playwright tests. Run `npx playwright install chromium` once | 68 passed |
| `npm run portability` | Portability test | PASS, 23 checks |
| `npm run bench` | Benchmark runner | PASS |
| `npm run examples:run` | Runnable examples | 5 passed |
| `npm run scan:secrets` | Secrets scan | 0 open findings |
| `npm run license:check` | License allowlist check | 0 failing |
| `npm run inventory` | Dependency and license inventory | PASS |
| `npm run publish:check` | Files that would be published (`git ls-files`, nothing is staged), structural rules and privacy scan | FB-RELEASE-PREP-01 |
| `npm run publish:evidence` | Writes sanitized copies of the local reports to `docs/evidence/` | FB-RELEASE-PREP-01 |
| `npm run demo:gen`, `npm run openapi:gen` | Regenerate demo data and the OpenAPI document | Not run in FB-CERT-01 |

A gate counts as PASS only with captured output from an actual run.

## Benchmark

Source: [`docs/benchmarks/engine-benchmark.md`](docs/benchmarks/engine-benchmark.md), copied from the benchmark gate of verify run `20261203T052150Z`. Each scenario reconciles 5,000 bank movements against 5,000 ledger movements, with 2 warm-up runs and 10 measured runs. Hardware: AMD Ryzen 9 270, 16 logical cores, 48 GiB RAM, Windows 11 Pro, Node.js v24.22.1, with other projects' workloads running on the same machine.

| Scenario | Median (ms) | p95 (ms) | Peak V8 heap (MiB) | Max RSS (MiB) |
|---|---:|---:|---:|---:|
| Typical | 496.002 | 732.990 | 100.8 | 239.5 |
| Repeated_References | 431.040 | 713.476 | 95.1 | 223.6 |
| Identical_Amounts | 2815.351 | 4086.924 | 405.5 | 553.5 |
| Large_Ambiguity | 4655.475 | 6395.056 | 661.5 | 809.1 |

The gate (every median at most 5 s) passed. Large_Ambiguity used 93% of the threshold, and its p95 was above 5 s. An earlier FB-CERT-01 run of the unchanged engine failed at 10.0 s on the loaded machine; FB-CERT-01 then removed duplicated Evidence work in the engine without changing its output (details and equivalence evidence in the benchmark document). These numbers do not describe other hardware.

## Security

- **Synthetic data only.** Demo identifiers carry the `DEMO-` prefix. A read-only scan found no tax identifiers without that prefix. The scan is recorded in [`docs/hackathon/secrets-ip-audit.md`](docs/hackathon/secrets-ip-audit.md).
- **Secrets.** The app reads them only from the environment variables listed in `.env.example`, which holds placeholders only. Other `.env*` files are git-ignored.
- **Demo session cookie.** `fb_session` is HttpOnly and SameSite=Lax and carries the `Secure` attribute in production mode. A session is created only when the user stores data (instant demo or import). The server erases it after 30 minutes without activity (`FISCALBRIDGE_SESSION_TTL_MINUTES`). Users can erase all data of their demo session at any time.
- **Session availability.** At most 100 sessions per process and 30 new sessions per minute. When all slots are taken, the app frees the least recently active session idle for at least 10 minutes; a session used more recently is never erased. Behind a trusted reverse proxy (`FISCALBRIDGE_TRUSTED_PROXY_HOPS`), each client address may open 5 sessions per 10 minutes. Forwarding headers are ignored otherwise. See [`docs/deployment.md`](docs/deployment.md#session-availability-limits).
- **Response headers.** Pages send a Content-Security-Policy with a per-request nonce and `strict-dynamic`. API responses use `default-src 'none'`. Every response sets `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, and a `Permissions-Policy` that disables the camera, microphone, geolocation, payment, USB and browsing topics.
- **Known trade-off.** `style-src` includes `'unsafe-inline'`, because React and Next.js inject inline styles. The source documents this in `apps/web/src/server/http/security-headers.ts`.
- **Limits.** Request bodies are capped at 2 MB plus 64 KB. CSV files are capped at 2 MiB and 5,000 data rows. In memory, the default capacity is 100 demo sessions, 500,000 stored movements and 256 MiB, with 20 imports and 20 runs per session. The audit log is bounded: 2,000 records per session and 50,000 in the process; an operation that cannot be recorded is rejected (`SESSION_LIMIT_EXCEEDED` or `CAPACITY_EXCEEDED`) before it changes anything. The deletion record of an erased session is kept only for the 1,000 most recent erasures. A limit violation returns an error code and leaves existing data unchanged.
- **Listening address.** The server binds to `127.0.0.1` by default. `FISCALBRIDGE_BIND_HOST` (`127.0.0.1`, `::1`, `localhost`, `0.0.0.0`, `::`) selects another interface, and any other value stops the server. `0.0.0.0` and `::` must be chosen on purpose. The Docker image does so inside the container, and `compose.yaml` publishes the port on `127.0.0.1` only.
- **Cookie over HTTP.** `FISCALBRIDGE_INSECURE_COOKIES=true` drops the `Secure` attribute for a production build served over plain HTTP on a non-local host. Use it for a local test only, never on a public deployment.
- **Container.** The image runs as the unprivileged user `node`, with a read-only root file system, no Linux capabilities, no privilege escalation, and limits of 1 GiB, 1 CPU and 256 processes. It carries no `sharp` or libvips binary and no test tools.
- **Not in P0.** No login, accounts or roles. No TLS termination: use a reverse proxy ([`docs/deployment.md`](docs/deployment.md)). No production deployment is defined.

## Limitations

- Demonstration software. It is not production financial software and gives no accounting, tax or audit advice.
- Data lives in memory inside one process, and a restart deletes it. The PostgreSQL adapter (P1) is not written.
- No user accounts, roles or authentication.
- No bank connections, ERP or tax-authority integration, e-invoicing, currency conversion or automatic accounting entries.
- Group matching (one movement against two to five) and manual pairing are not implemented.
- Real AI is off by default. Simulated mode uses a mock provider. The owner ran one controlled real call with `gpt-6-luna` and reported it passed validation (`source=AI fallback=none`); that is the owner's evidence, described in [`docs/ai-real.md`](docs/ai-real.md#owner-run-real-test-evidence-supplied-by-the-owner). No automated test calls a provider.
- The verification gate (`npm run verify`, 17 gates after a clean `npm ci`) passed end to end in run `20261204T194136Z` for this release; the sanitized logs are in [`docs/evidence/fb-release-01`](docs/evidence/fb-release-01).
- The benchmark comes from one machine and one run.

## Built with Kiro

The project was built with Kiro, using spec-driven development, steering files and property-based testing. The repository keeps the artifacts in [`.kiro/specs/fiscalbridge-ai`](.kiro/specs/fiscalbridge-ai) and [`.kiro/steering`](.kiro/steering). The evidence and its limits are described in [`docs/hackathon/kiro-development-evidence.md`](docs/hackathon/kiro-development-evidence.md).

## Documentation

- [OpenAPI 3.1 document](docs/openapi/openapi.json)
- [Deployment: Docker, local run, HTTPS proxy preparation](docs/deployment.md)
- [ERP integration blueprint](docs/integration/erp-integration-blueprint.md)
- [Dependency and license inventory](docs/dependency-license-inventory.md)
- [Engine benchmark](docs/benchmarks/engine-benchmark.md) and [raw results](docs/benchmarks/results/engine-benchmark-results.md)
- [Module inventory](docs/module-inventory.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- Package READMEs: [financial-contracts](packages/financial-contracts/README.md), [reconciliation-core](packages/reconciliation-core/README.md), [reconciliation-importers](packages/reconciliation-importers/README.md), [anomaly-analysis](packages/anomaly-analysis/README.md), [reconciliation-application](packages/reconciliation-application/README.md), [reconciliation-persistence](packages/reconciliation-persistence/README.md)
- [Web API notes](apps/web/API.md)
- [Specification: requirements, design and tasks](.kiro/specs/fiscalbridge-ai)
- [Hackathon material (drafts)](docs/hackathon)

## License

Apache License 2.0. See [LICENSE](LICENSE). Third-party components and their obligations are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); the full package inventory is [`docs/dependency-license-inventory.md`](docs/dependency-license-inventory.md).

---

Demo with synthetic data. Not production financial software.
