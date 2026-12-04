---
inclusion: always
---

# Structure

## Package graph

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

## Allowed workspace imports (exhaustive; anything else fails `dep:check`)

| Package | May import |
|---|---|
| `financial-contracts` | nothing |
| `reconciliation-core` | `financial-contracts` |
| `reconciliation-importers` | `financial-contracts` |
| `anomaly-analysis` | `financial-contracts` |
| `reconciliation-application` | `financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis` |
| `reconciliation-persistence` | `financial-contracts`, `reconciliation-application` |
| `apps/web` | any package |
| `examples/` | any domain package, never `apps/web` |

Also enforced:
- Only `apps/web` may depend on `next`, `react`, `react-dom`. No package imports an `apps/web` module.
- Only `reconciliation-persistence` may depend on a DB driver or ORM.
- Only the OpenAI_Compatible_Adapter may reference an LLM SDK or endpoint URL.
- No circular imports between or within packages.
- Ports (persistence, `ClockPort`, `IdGeneratorPort`, `LlmProvider`) are typed only with Contracts_Package types and TypeScript built-ins.
- `apps/web` is the only composition root. React components do no Money arithmetic and no status derivation; they render use case outputs.

## Repository layout

```
FiscalBridgeAI/
  package.json  package-lock.json  tsconfig.base.json  tsconfig.json
  .dependency-cruiser.cjs  .env.example  .gitignore  .editorconfig  LICENSE  README.md
  compose.yaml                      # Web_App; P1 adds fiscalbridge-postgres
  packages/
    financial-contracts/            # Zod schemas, validate, Money, MoneyCodec, CurrencyTable, hashing helper
    reconciliation-core/            # reconcile(): pure deterministic engine (critical path)
    reconciliation-importers/       # importCsv, proposeProfileAndMapping, exportCsv, toMovementId
    anomaly-analysis/               # deterministic + AI explainer, LlmProvider port, validators
    reconciliation-application/     # use cases, ports, deterministic Clock/ID test doubles
    reconciliation-persistence/     # In_Memory_Adapter (P0), PostgreSQL_Adapter (P1), contract suite
  apps/web/                         # Next.js 16, proxy.ts, route handlers, composition root, UI
  examples/                         # runnable public-API examples
  scripts/                          # scan-forbidden-apis, portability-test, demo-generator,
                                    # benchmark-runner, secrets-scan, license-check
  tests/integration/                # cross-package integration tests
  docs/
    hackathon/                      # kiro-development-evidence, devpost, video-script, secrets-ip-audit
    integration/erp-integration-blueprint.md
    benchmarks/engine-benchmark.md
    openapi/openapi.json
  .kiro/steering  .kiro/specs  .kiro/hooks   # versioned, no secrets, no personal data
```

## Per-package conventions

- `src/index.ts` is the only public entry; `dist/` is build output.
- Unit tests next to sources as `*.test.ts`; property tests in `test/properties/pNN-<name>.prop.test.ts` using the shared `fcConfig` and tagged `Feature: fiscalbridge-ai, Property {n}: {text}`.
- Regression tests for counterexamples are named after the property and the case.
- `tsconfig.json` per package: `composite: true`, `references` only to allowed upstream packages.
