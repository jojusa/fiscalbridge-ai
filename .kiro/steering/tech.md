---
inclusion: always
---

# Tech Stack

## Mandated (owner)

| Concern | Choice |
|---|---|
| Runtime | Node.js 24 (`engines.node >=24`) |
| Language | TypeScript, `strict: true`, ESM everywhere (`"type": "module"`) |
| Monorepo | npm workspaces (`packages/*`, `apps/*`, `examples`), committed `package-lock.json`, `npm ci` in verification |
| Web | Next.js 16 App Router (`proxy.ts`, not `middleware.ts`), React 19, Tailwind CSS |
| Validation | Zod v4 (`z.codec` for bigint ↔ string, `z.toJSONSchema` draft-2020-12 for OpenAPI 3.1) |
| Unit/integration tests | Vitest (always run non-interactively: `vitest run`) |
| Property tests | fast-check, ≥100 runs, seed from `FC_SEED` with a fixed default; print seed and counterexample path on failure |
| E2E | Playwright (+ axe for accessibility) |
| Hashing | `sha256` from `@noble/hashes` (portable, no `node:` modules); never hand-rolled |
| Containers | Docker Compose |
| HTTP contracts | OpenAPI 3.1 |
| Database (P1 only) | PostgreSQL 18, `NUMERIC(38,0)` for minor units |
| Boundary tooling | dependency-cruiser, per-package `tsconfig` project references, AST source scan (ts-morph) |

## Excluded

Kubernetes, microservices, Redis. No ORM or DB driver outside `reconciliation-persistence`. No LLM vendor SDK or LLM endpoint URL outside the OpenAI_Compatible_Adapter (server-only code in `apps/web`).

## Conventions

- Each domain package exposes one public entry: `"exports": { ".": "./dist/index.js" }`. No deep imports.
- Errors are values: domain functions return `Result<T, Code>` with stable string codes; expected conditions never throw.
- Zod schemas are the single source of truth; types come from `z.infer`.
- Dates are `YYYY-MM-DD` strings; timestamps are ISO 8601 UTC strings from the Clock_Port.
- Time and randomness enter only through `ClockPort` and `IdGeneratorPort`; tests use the deterministic implementations.
- Secrets only from environment variables listed in `.env.example` (placeholders only). `.env*` other than `.env.example` is git-ignored.
- AI configuration reads only `AI_MODE`, `AI_REAL_PROVIDER_ENABLED`, `FISCALBRIDGE_LLM_BASE_URL`, `FISCALBRIDGE_LLM_MODEL`, `FISCALBRIDGE_LLM_API_KEY`, `AI_TIMEOUT_MS`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_INPUT_TOKENS`, `AI_SESSION_MAX_CALLS`, `AI_REASONING_EFFORT`, `AI_RESPONSE_FORMAT`, `AI_GLOBAL_*` (`AI_MAX_INPUT_TOKENS`, `AI_SESSION_MAX_CALLS`, `AI_REASONING_EFFORT` and `AI_RESPONSE_FORMAT` were added by FB-AI-REAL-01 for the owner's input and per-session budgets and for reasoning models). No fallback to generic vendor variables, credential files or CLI configs.
- Tests never open network connections to non-local hosts.
- Commands run by agents must terminate (no watch mode).

## Verification gate

`npm run verify`, after a clean `npm ci`, in order, exiting non-zero on the first failure:
dependency rules → typecheck → lint → build → unit → property → integration (incl. concurrency) → portability → security → Playwright E2E → benchmark → `npm audit` (high/critical) → secrets scan (incl. `.kiro`) → license allowlist check.
