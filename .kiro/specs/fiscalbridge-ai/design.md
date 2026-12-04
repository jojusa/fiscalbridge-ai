# Design Document

## Overview

FiscalBridge AI reconciles a bank-statement CSV against a ledger CSV with a **deterministic engine that decides** and a **generative layer that only explains**. The design splits the system into framework-free domain packages (reusable, one-way, by a future commercial product) and a thin `apps/web` shell that owns all Next.js/React/HTTP/LLM concerns.

This document is implementation-driving. It specifies module boundaries and how they are enforced, the public contracts (TypeScript signatures + Zod schema strategy), the exact-money module, the reconciliation algorithm with indexing and pseudocode, corrected state machines with concurrency control, session isolation, the AI explanation pipeline, the web/HTTP surface, the synthetic data generator, the correctness properties mapped to requirements, the testing strategy, and the `npm run verify` gate.

**Build order priority:** P0 **FB-02 (reconciliation-core engine)** must be correct first. The engine depends only on `financial-contracts`, so contracts + money + engine + their property tests form the critical path. Everything else (importers, application, persistence, web, AI) is built around a proven engine.

### Architecture Decision Records (autonomous, under delegated authority)

- **ADR-1 (reuse/portability):** Domain logic lives in packages that never import `next`, `react`, `react-dom`, a DB driver/ORM, or an LLM SDK. Enforced by **dependency-cruiser** forbidden rules + per-package `tsconfig` project references (Req 1, 2).
- **ADR-2 (financial exactness):** Money is `{ minorUnits: bigint; currency; scale }`. No `number`, `parseFloat`, `toFixed` anywhere in money paths; a lint/source-scan gate fails the build if used (Req 4.9, 4.10).
- **ADR-3 (serialization):** `bigint` minor units serialize as a **base-10 string**; a JSON number in a minor-units field is rejected (`MINOR_UNITS_NOT_STRING`). Round-trip is a property test (Req 3.7, 4.2, 4.8).
- **ADR-4 (determinism):** The engine is a pure function `(bank, ledger, ruleConfig) → result`. No clock, no RNG, no env, no I/O. IDs derive from content; candidate selection is order-independent (Req 2.1, 6.20, 7.4, 7.5).
- **ADR-5 (traceability):** Every Match and Anomaly carries structured Evidence; every state change appends an Audit_Log record; the AI validator checks explanations against Evidence (Req 6.10, 16, 10.14).
- **ADR-6 (secure by default):** CSV formula-injection neutralization on export, untrusted-data delimiters in prompts, HttpOnly/SameSite cookies, CSP headers, in-memory file processing, secrets only from env (Req 13.3, 10.4, 14.1, 17).
- **ADR-7 (transactional integrity):** State changes use optimistic concurrency (`expected Run_Version`) + idempotency keys; the in-memory adapter serializes writes per run within one process and documents the single-process-only guarantee (Req 8.11–8.14, 15.3).
- **ADR-8 (duplicate prevention):** Re-importing identical file content in the same session/source/profile returns the existing Import_Result; `Movement_ID` derivation includes the Import_Profile fingerprint — see §3.11 (Req 5.11, open item).
- **ADR-9 (package set):** Keep the six proposed domain packages plus `apps/web` and `examples/`. **No merges.** Rationale: Req 1.1 names each package explicitly as a verification target; merging would break the dependency-rule gate and the "build core without web" gate. `reconciliation-importers` and `anomaly-analysis` are siblings of the engine (both depend only on contracts), which keeps the engine minimal for FB-02.
- **ADR-10 (stack specifics):** Zod **v4** (native `z.toJSONSchema` for OpenAPI 3.1, `z.codec` for bigint↔string). Next.js **16** uses `proxy.ts` (renamed from `middleware.ts`) for the session-cookie boundary. All packages are **ESM** (`"type": "module"`). Licensed **Apache-2.0**; repo stays private until the owner authorizes publication.

---

## Architecture

### Package graph and allowed edges

```mermaid
flowchart TD
    subgraph domain[Framework-free domain packages]
        C[financial-contracts]
        E[reconciliation-core]
        I[reconciliation-importers]
        A[anomaly-analysis]
        APP[reconciliation-application]
        P[reconciliation-persistence]
    end
    W[apps/web]
    X[examples/]

    E --> C
    I --> C
    A --> C
    APP --> C
    APP --> E
    APP --> I
    APP --> A
    P --> C
    P --> APP
    W --> C
    W --> E
    W --> I
    W --> A
    W --> APP
    W --> P
    X --> C
    X --> E
    X --> I
    X --> A
    X --> APP
```

**Allowed edges (exactly, Req 1.2):**

| Package | May import |
|---|---|
| `financial-contracts` | (nothing) |
| `reconciliation-core` | `financial-contracts` |
| `reconciliation-importers` | `financial-contracts` |
| `anomaly-analysis` | `financial-contracts` |
| `reconciliation-application` | `financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis` |
| `reconciliation-persistence` | `financial-contracts`, `reconciliation-application` |
| `apps/web` | any package |
| `examples/` | any domain package (never `apps/web`) |

**Forbidden, build-failing (Req 1.3, 2.1):**
- Any package except `apps/web` importing `next`, `react`, `react-dom`, or an `apps/web` module.
- Any package except `reconciliation-persistence` importing a DB driver/ORM (`pg`, `postgres`, `drizzle-orm`, `kysely`, `prisma`, `typeorm`, `sequelize`).
- Any module except `OpenAI_Compatible_Adapter` importing an LLM vendor SDK or referencing an LLM endpoint URL.
- `reconciliation-core` / `financial-contracts` referencing `fetch`, any `node:` builtin, `process.env`, `Date.now`, zero-arg `new Date()`, or `Math.random`.
- Any circular import (between or within packages).

### Enforcement mechanism

1. **dependency-cruiser** (`.dependency-cruiser.cjs`, run as the first gate of `npm run verify`): one `forbidden` rule per constraint above, each with a `comment`, `severity: "error"`, `from`/`to` path + `pathNot` globs. `no-circular` covers Req 1.4. Rules target compiled source via `tsPreCompilationDeps: true`.
2. **Per-package `tsconfig`** with `composite: true` and `references` listing only allowed upstream packages. TypeScript cannot resolve a disallowed package because it is not referenced and not in that package's `dependencies`. `tsc -b` builds the DAG; building `reconciliation-core` resolves only `financial-contracts` (Req 1.6, 2).
3. **Source-scan gate** (`scripts/scan-forbidden-apis.mjs`): a regex/AST scan failing on `fetch`, `node:*`, `process.env`, `Date.now`, `new Date()` (zero-arg), `Math.random` inside `reconciliation-core`/`financial-contracts`, and on `parseFloat`/`Number.parseFloat`/`toFixed` inside the money paths (Req 2.1, 4.10). AST (ts-morph) preferred over raw regex to avoid comment/string false positives.
4. **`package.json` `exports`**: each domain package exposes exactly one public entry (`"exports": { ".": "./dist/index.js" }`); deep imports are disallowed, so the public API is a single documented surface (Req 1.7).
5. **Portability test** (`scripts/portability-test`): a standalone folder with its own `package.json` depending only on the built `reconciliation-core` + `financial-contracts` tarballs, run under Node 24; it reconciles a fixture containing an amount above `2^53` minor units and asserts the expected result. CI asserts the installed dependency tree contains no `next`/`react`/`pg`/LLM SDK (Req 2.2).

### Runtime composition (apps/web only)

`apps/web` is the single **composition root**. It instantiates adapters (`In_Memory_Adapter`, `SystemClock`, `UuidIdGenerator`, selected `LLM_Provider`) and injects them into Application_Layer use cases. React components and route handlers call use cases; they never do money math or status derivation (Req 1.5).

---

## Components and Interfaces

### 3.1 `financial-contracts` — types, validators, versioning

Public surface: one TypeScript type + one Zod schema per contract, a `validate<T>` helper returning a discriminated result, and `CONTRACT_VERSION`.

```ts
export const CONTRACT_VERSION = 1 as const;

export type ValidationIssue = { path: string; code: string; message: string };
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

// Generic validator wrapper around a Zod schema; maps ZodError → ValidationIssue[]
export function validate<T>(schema: ZodType<T>, input: unknown): ValidationResult<T>;
```

- **Zod strategy:** schemas are authored once; `z.infer` produces the TS type (single source of truth). `validate` runs `safeParse`, flattens issues to `{ path, code, message }` where `code` is set via each schema's `.refine(..., { params: { code } })` or an issue-code map. OpenAPI 3.1 JSON Schema is produced by `z.toJSONSchema(schema, { target: "draft-2020-12" })` (Zod v4 native) (Req 17.1).
- **Versioning:** every top-level contract schema includes `contractVersion: z.literal(CONTRACT_VERSION)`. A mismatching literal yields issue code `UNSUPPORTED_CONTRACT_VERSION` via a pre-check that reads `input.contractVersion` before full parse (Req 3.2, 3.4).
- **Dates/timestamps:** calendar dates are `YYYY-MM-DD` strings (`z.string().regex(ISO_DATE)` + real-calendar check rejecting `2026-02-30`); timestamps are ISO-8601 UTC strings (Req 3.5).
- **Validation at boundaries (Req 3.6):** HTTP handlers, the importer, the LLM response path, and the persistence read path each call `validate` before use.

### 3.2 Money module (`financial-contracts/money`)

```ts
export interface Money { readonly minorUnits: bigint; readonly currency: CurrencyCode; readonly scale: Scale }

export function add(a: Money, b: Money): Result<Money, "CURRENCY_MISMATCH">;
export function sub(a: Money, b: Money): Result<Money, "CURRENCY_MISMATCH">;
export function neg(a: Money): Money;
export function abs(a: Money): Money;
export function cmp(a: Money, b: Money): Result<-1 | 0 | 1, "CURRENCY_MISMATCH">;
export function isZero(a: Money): boolean;

// Parsing/formatting (string ↔ Money), never touching `number`
export function parseAmount(text: string, fmt: FormatProfile, scale: Scale):
  Result<bigint, AmountErrorCode>;              // returns signed minor units
export function formatMinorUnits(minor: bigint, scale: Scale): string; // "-12345.67"

// JSON codec: bigint ↔ base-10 string
export const MoneyCodec: ZodCodec; // decode: string→bigint; encode: bigint→string
```

- `add/sub/cmp` require equal `currency` **and** `scale`, else `CURRENCY_MISMATCH` with no value (Req 4.4). All arithmetic is native `bigint` (exact, Req 4.3, 4.7).
- **Scale** comes from the `CurrencyTable`, fixed per Web_App process (Req 4.6, autonomous decision). `Scale ∈ 0..4`.
- **`parseAmount` algorithm** (Req 5.15, 4.9):
  1. Trim; reject if length > 40 → `AMOUNT_OUT_OF_RANGE`.
  2. Optional single leading `-`. (A `-` in a debit/credit/absolute column is detected upstream and reported `NEGATIVE_IN_ABSOLUTE_COLUMN`.)
  3. Integer part: digits ungrouped, or grouped by the configured thousands separator into a first group of 1–3 digits then groups of exactly 3. Any other grouping/char → `AMOUNT_FORMAT_INVALID`.
  4. Optional configured decimal separator then ≥1 digit. A non-configured separator, currency symbol, or stray space → `AMOUNT_FORMAT_INVALID`.
  5. Strip grouping; count significant integer digits (>15) → `AMOUNT_OUT_OF_RANGE`; fractional digits > scale → `PRECISION_EXCEEDS_SCALE`.
  6. Compose `minor = sign * (intDigits * 10^scale + fracDigitsPaddedToScale)` using `bigint`. If result is `0n` → caller maps to `AMOUNT_ZERO`.
- **Limits:** `|minor| < 10^(15+scale) ≤ 10^19` (Amount_Text_Limits). This exceeds `2^53`, which is why `number` is forbidden and PostgreSQL uses `NUMERIC(38,0)` not `BIGINT` (Req 4.12, 20.4).
- `formatMinorUnits` builds the decimal string by `bigint` division/modulo and zero-padding; the display layer adds locale grouping on the already-formatted string (no float) (Req 11.9).

### 3.3 `reconciliation-core` — the engine (FB-02, critical path)

Public API:

```ts
export const ENGINE_VERSION = 1 as const;
export function reconcile(
  bank: readonly BankMovement[],
  ledger: readonly LedgerMovement[],
  config: RuleConfig,
): Result<ReconciliationResult, EngineErrorCode>; // pure, deterministic
```

#### Indexing (Req 22.5 — no O(n·m) scan)

Build, per side, hash-map indexes over the Run_Scope (all keyed within `(currency, accountScopeId)` which every candidate pair must share, Req 6.1):

- `byAmount`: key `currency|accountScope|signedAmount` → movements (drives R1–R3, exact amount equality).
- `byRef`: key `currency|accountScope|normalizedReference` (non-empty) → movements (drives R2; intersect with `byAmount` for R1/R2).
- `byDate` buckets and a sorted date list per `(currency, accountScope)` to enumerate ledger movements within `±Date_Tolerance_Days` of a bank movement for R3/R4 (window scan, not full cross-product).
- `byDirectionRef`: key `currency|accountScope|direction|normalizedReference` → movements (drives R4, equal direction + equal reference).
- Duplicate-signature index: key `source|date|signedAmount|currency|(normalizedReference or description)` → movements (Potential_Duplicate, Req 6.7).
- Reference-collision index per source: `source|currency|accountScope|normalizedReference` → movements (Req 6.18).

Candidate enumeration per bank movement uses the smallest applicable index, bounding comparisons to realistic candidate sets. Complexity: building indexes is `O(n+m)`; per-movement candidate work is proportional to the candidate set (bounded by `Max_Candidates_Per_Movement` for ambiguity evidence). Worst case (Identical_Amounts / Large_Ambiguity scenarios) is governed by candidate-group sizes, measured by the Benchmark_Runner against the 5-second target (Req 6.16, 22).

#### Rule precedence and selection (pseudocode)

```
validateRuleConfig(config) or return RULE_CONFIG_INVALID
assertNoDuplicateMovementId(bank, ledger) or return DUPLICATE_MOVEMENT_ID

matched = {}            # movementId -> matchId (claims from higher-priority rules)
ambiguous = {}          # movementIds excluded from lower-priority rules
anomalies = []; matches = []

# Pre-pass anomalies that gate Auto_Reconciled:
detectPotentialDuplicates()     # Req 6.7  -> set of movementIds
detectReferenceCollisions()     # Req 6.18 -> set of movementIds
detectCurrencyMismatch()        # Req 6.6  -> anomaly + block pair match

for rule in [R1, R2, R3, R4]:          # priority order
    for m in eligibleMovements(rule):  # skip matched/ambiguous from higher rules
        cands = candidates(rule, m)    # via indexes, equal currency+accountScope
        record candidate pairs
    # reciprocity: a pair (b,l) is a unique match under `rule` iff
    #   b is l's only candidate AND l is b's only candidate under `rule`
    for each movement with >=2 candidates:
        emit Ambiguous_Match anomaly (cap candidates, Req 6.19)
        for each distinct recorded candidate pair: emit Pending_Review Match
        mark movements ambiguous (exclude from lower rules, Req 6.2, 7.11)
    for each reciprocal-unique pair (b,l):
        status = rule.statusWhenUnique
        if b or l in {potentialDup, referenceCollision}: status = Pending_Review  # Req 6.7/6.18
        if rule == R4: status = Pending_Review; emit Amount_Difference anomaly   # Req 6.5
        emit Match(rule, b, l, evidence, status); claim b,l
# Post rules:
for unmatched bank m with negative amount, |amt| <= FeeMax[currency], desc has Fee_Keyword:
    emit Possible_Bank_Fee anomaly                      # Req 6.8
for remaining unmatched (no fee anomaly):
    emit Unmatched_Bank/Ledger_Movement anomaly         # Req 6.9
deriveMovementStatus()  # Req 6.11
computeSummaryTotals()  # Req 11.2/11.3 inputs
```

- **Auto_Reconciled guard (Req 6.17, 7.3, 7.10):** a Match is Auto_Reconciled only if equal currency, equal signed amount (⇒ zero Amount_Difference), equal direction, equal account scope, both in Run_Scope, rule's date condition met, reciprocal-unique, and not in any Ambiguous/Potential_Duplicate/Reference_Collision anomaly. Equal reference alone never auto-reconciles. R4 is always Pending_Review.
- **Deterministic IDs & ordering (Req 6.20, 7.4, 7.5):** `matchId = hash(ruleId + sortedMovementIds)`; `anomalyId = hash(anomalyType + sortedMovementIds)`; candidate lists sorted by `Movement_ID`; outputs sorted by ID. Selection reads indexes in a key-sorted order so input permutation cannot change results.
- **Evidence (Req 6.10):** rule id+version, involved movement ids, compared field values (Original/Normalized reference + Reference_Match_Kind where references compared), Confidence_Level, and for pair outcomes `Date_Difference_Days` and (only when equal currency) `Amount_Difference`.

### 3.4 `reconciliation-importers`

```ts
export function importCsv(bytes: Uint8Array, profile: ImportProfile, accountScope: AccountScopeId):
  Result<ImportResult, FileErrorCode>;
export function proposeProfileAndMapping(headerRow: string[], source: "bank" | "ledger"):
  { profile: ImportProfile; mapping: ColumnMapping };
export function exportCsv(run: ReconciliationRun, result: ReconciliationResult): string;      // Req 13
export function toMovementId(source, fileHash, rowNumber, profileFingerprint): MovementId;      // §3.11
```

- Decode UTF-8 (strip leading BOM); reject invalid UTF-8 → `INVALID_ENCODING`. File-level guards: `>2MB` → `FILE_TOO_LARGE`, `>5000` data rows → `TOO_MANY_ROWS`, no data rows → `EMPTY_FILE`, unclosed quote → `CSV_MALFORMED` (Req 5.8). RFC 4180 parsing with the profile delimiter; first non-empty row is the header (Req 5.1).
- Header validation: empty/duplicate header (trim+casefold) → `HEADER_INVALID` (Req 5.22). Mapping completeness → `MAPPING_INCOMPLETE` (Req 5.3). Format profile with decimal==thousands → `FORMAT_PROFILE_INVALID` (Req 5.5). Absolute_With_Type empty/overlapping type lists → `IMPORT_PROFILE_INVALID` (Req 5.17).
- Per-row: assign `Row_Status`, compute `Signed_Amount` from the Amount_Layout + Sign_Convention (Req 5.6), store every raw cell in `Original_Values` literally (never evaluate leading `= + - @`) (Req 5.9). Row errors follow the fixed precedence of Req 5.21 (`COLUMN_COUNT_MISMATCH` alone for wrong field count; else first applicable condition per affected column) so output is deterministic.
- Normalization idempotent (Req 5.13); robustness: any ≤2MB byte input yields an ImportResult or a file-level error, never a throw (Req 5.14). Duplicate-row warning `DUPLICATE_ROW` (Req 5.10). Re-import of identical content/profile returns existing result (Req 5.11, via Application_Layer). Export neutralizes formula-injection and emits amount columns as `^-?\d+(\.\d+)?$` from `bigint` (Req 13.3).

### 3.5 `anomaly-analysis`

```ts
export interface LlmProvider {               // Port, contracts-typed only
  complete(req: LlmRequest): Promise<LlmResponse>;
}
export function explainDeterministic(anomaly: Anomaly, run: ReconciliationResult): Explanation;
export function explainWithAi(anomaly, run, provider, limits, clock): Promise<Explanation>;
export function validateExplanation(resp: unknown, anomaly, run): ValidationResult<Explanation>;
```

Deterministic explanation is a pure function of Evidence (identical input ⇒ identical output, Req 10.1). The AI path builds a prompt, calls the port, validates, and falls back. See §7 for the full pipeline.

### 3.6 `reconciliation-application`

Use cases (each takes a `DemoSessionId`, Req 14.2): `importMovements`, `createRun`, `executeRules`, `queryResults`, `reviewAnomaly`, `approveMatch`, `rejectMatch`, `reverseMatch`, `exportRun`, `deleteSessionData`, plus P1 `pairMovements`. Ports:

```ts
export interface ClockPort { nowUtc(): string }                 // ISO-8601 UTC
export interface IdGeneratorPort { sessionId(): string; recordId(): string }
export interface LlmProvider { /* see §3.5 */ }
export interface ImportResultRepo  { /* save/get by session */ }
export interface RunRepo           { /* save/get; atomic version-checked write */ }
export interface ManualDecisionRepo{ /* append/read */ }
export interface ExplanationRepo   { /* get/put keyed by session+evidenceHash+provider+model+promptVersion */ }
export interface IdempotencyRepo   { /* get/put by (session, key) */ }
export interface AuditLogRepo      { /* append/read only */ }
export interface SessionRepo       { /* create/touch/delete; capacity enforcement */ }
```

All ports are typed only with Contracts types + TS builtins (Req 1.8). Optimistic concurrency, idempotency ordering, supersede/restore, audit appending live here (§5, §6). Reconciled/pending/rate aggregates are computed here (Req 11.2–11.3), never in React.

### 3.7 `reconciliation-persistence`

`In_Memory_Adapter` (P0) implements every port with `Map`s keyed by session id; a shared **adapter contract test suite** exercises all ports and is reused by the P1 `PostgreSQL_Adapter` (Req 15.2, 20.1). Atomic version-checked writes (§5). Capacity limits enforced (Req 15.7, 14.9). Documented as non-durable, single-process, no distributed guarantee (Req 15.4). P1 `PostgreSQL_Adapter`: `NUMERIC(38,0)` amount columns, parameterized queries, session id in every table + filter, versioned idempotent migrations, one transaction per operation (Req 20).

### 3.8 Web app architecture

See the dedicated §8.

### 3.9 HTTP API

See §9.

### 3.10 Synthetic data

See §10.

### 3.11 Movement_ID derivation (open item resolved)

**Problem:** Req 5's `Movement_ID` is `hash(source, fileHash, rowNumber)`. If the same file is re-imported with a *different* Import_Profile (e.g., a different Amount_Layout, which changes the normalized `Signed_Amount`/`Direction`), two different movements would collide on one id.

**Decision (ADR-8):** derive `Movement_ID = hash(source || fileHash || profileFingerprint || rowNumber)`, where `profileFingerprint = SHA-256` of the canonical JSON of the Import_Profile's semantic fields (format profile, amount layout, sign convention, column mapping, currency, account scope — excluding the human-readable name). Keep the exact-content dedupe of Req 5.11 at the **Application_Layer**: re-import with the *same* content **and** same profile + account scope returns the existing Import_Result (same ids, no new movements); re-import with a *different* profile produces a distinct Import_Result whose movements have distinct ids.

**Justification vs. the alternative** (reject duplicate file hash within a session): rejecting would block the legitimate demo flow of trying bank-vs-ledger layouts on the same bytes and would make the Account_Scope_ID/profile experiments impossible. Including the profile fingerprint keeps ids stable for a given (content, profile) pair (so re-running is deterministic, Req 5.11) while guaranteeing uniqueness across profiles, which also preserves the engine's `DUPLICATE_MOVEMENT_ID` guard as a real integrity check rather than a false trigger (Req 6.14).

---

## Data Models

Representative contract signatures (`z.infer` of the matching Zod schema; all top-level contracts carry `contractVersion`).

```ts
type CurrencyCode = string;          // ISO-4217 alpha-3, validated against CurrencyTable keys
type Scale = 0 | 1 | 2 | 3 | 4;
type CurrencyTable = Record<CurrencyCode, Scale>;   // COP2 USD2 EUR2 JPY0 KWD3 (defaults)

type Direction = "Inflow" | "Outflow";
type ReferenceMatchKind = "Exact" | "Normalized";
type RowStatus = "Valid" | "Validation_Error";

interface Movement {                 // Bank_Movement / Ledger_Movement share shape
  movementId: string;
  externalId?: string;
  accountScopeId: string;
  date: string;                      // YYYY-MM-DD
  signedAmount: Money;
  direction: Direction;
  originalAmountText: string;
  originalReference: string;
  normalizedReference: string;       // NFKD, strip marks, uppercase, [A-Z0-9] only
  description: string;
  originalValues: Record<string, string>;
  sourceRowNumber: number;
}

type AmountLayout = "Signed_Column" | "Debit_Credit_Columns" | "Absolute_With_Type";
interface FormatProfile { delimiter: "," | ";" | "\t"; decimal: "." | ","; thousands: "" | "." | "," | " "; dateFormat: "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" }
interface SignConvention { invertSign?: boolean; inflowColumn?: "debit" | "credit"; inflowTypeValues?: string[]; outflowTypeValues?: string[] }
interface ColumnMapping { date?: string; amount?: string; debit?: string; credit?: string; movementType?: string; currency?: string; reference?: string; description?: string; externalId?: string }
interface ImportProfile { contractVersion: 1; name: string; source: "bank" | "ledger"; format: FormatProfile; layout: AmountLayout; sign: SignConvention; mapping: ColumnMapping; defaultCurrency: CurrencyCode; defaultAccountScopeId: string }

interface RowError { rowNumber: number; column?: string; code: string; message: string; originalValue?: string }
interface ImportResult { contractVersion: 1; profile: ImportProfile; accountScopeId: string; movements: Movement[]; rowErrors: RowError[]; warnings: string[]; totalRows: number; acceptedRows: number; rejectedRows: number; fileContentHash: string }

interface RuleConfig {
  contractVersion: 1; version: number;
  enabledRules: ("R1" | "R2" | "R3" | "R4")[];
  dateToleranceDays: number;                         // 0..31, default 3
  amountDifferenceLimit: Record<CurrencyCode, string>;     // minor units as string
  amountDifferenceLimitBps?: Record<CurrencyCode, number>; // 0..10000
  r3AutoAccept: boolean;                             // default false
  maxCandidatesPerMovement: number;                  // 2..100, default 20
  feeKeywords: string[];
  feeMaxAmount: Record<CurrencyCode, string>;        // minor units as string
  groupMatching: boolean;                            // P1, default false
}

type MatchStatus = "Auto_Reconciled" | "Pending_Review" | "Manually_Reconciled" | "Rejected" | "Superseded" | "Reversed";
type MovementStatus = "Auto_Reconciled" | "Manually_Reconciled" | "Pending_Review" | "Unmatched";
type ConfidenceLevel = "High" | "Medium" | "Low";
type AnomalyType = "Amount_Difference" | "Ambiguous_Match" | "Potential_Duplicate" | "Reference_Collision" | "Currency_Mismatch" | "Possible_Bank_Fee" | "Unmatched_Bank_Movement" | "Unmatched_Ledger_Movement";

interface Evidence {
  ruleId: string; ruleVersion: number;
  movementIds: string[];
  comparedFields: Record<string, unknown>;          // includes originalReference, normalizedReference, referenceMatchKind
  amountDifference?: Money;                          // only when equal currency
  dateDifferenceDays?: number;
  confidenceLevel: ConfidenceLevel;
  candidateTotal?: number;                           // Ambiguous_Match cap evidence
}
interface Match { matchId: string; ruleId: string; bankMovementId: string; ledgerMovementId: string; evidence: Evidence; confidenceLevel: ConfidenceLevel; status: MatchStatus; supersededBy?: string }
interface Anomaly { anomalyId: string; type: AnomalyType; movementIds: string[]; evidence: Evidence }

interface ReconciliationResult {
  contractVersion: 1; engineVersion: number; ruleConfigVersion: number;
  matches: Match[]; anomalies: Anomaly[];
  movementStatus: Record<string, MovementStatus>;
  summaryByCurrency: Record<CurrencyCode, CurrencySummary>;
}
interface CurrencySummary { bankCount: number; bankTotal: Money; ledgerCount: number; ledgerTotal: Money; reconciledAmount: Money; pendingAmount: Money; reconciliationRate: number | "N/A"; anomalyCounts: Record<AnomalyType, number> }

interface ReconciliationRun { contractVersion: 1; runId: string; accountScopeId: string; bankImport: ImportResult; ledgerImport: ImportResult; ruleConfig: RuleConfig; engineVersion: number; createdAt: string; runVersion: number; result: ReconciliationResult }

type ManualDecisionKind = "approve" | "reject" | "reverse" | "pair";   // pair = P1
interface ManualDecision { contractVersion: 1; kind: ManualDecisionKind; matchId?: string; movementIds?: string[]; reason: string; actor: string; timestamp: string; expectedRunVersion: number; idempotencyKey: string }

type ExplanationSource = "AI" | "Simulated_AI" | "Deterministic";
type FallbackReasonCode = "SCHEMA_INVALID" | "CITATION_INVALID" | "REVIEW_ACTION_INVALID" | "EVIDENCE_MISMATCH" | "UNSUPPORTED_AMOUNT" | "PROVIDER_ERROR" | "PROVIDER_TIMEOUT" | "AI_QUOTA_EXCEEDED" | "AI_GLOBAL_LIMIT_REACHED";
type ReviewAction = "verify_amounts" | "check_missing_ledger_entry" | "check_missing_bank_movement" | "check_duplicate_posting" | "choose_correct_candidate" | "record_bank_fee_manually" | "confirm_currency" | "contact_bank";
interface VerifiedFact { movementId?: string; field: string; value: string; currency?: CurrencyCode }
interface Explanation { contractVersion: 1; anomalyType: AnomalyType; ruleId?: string; source: ExplanationSource; summary: string; verifiedFacts: VerifiedFact[]; hypotheses: string[]; recommendations: ReviewAction[]; uncertainty: ConfidenceLevel; citedMovementIds: string[]; fallbackReason?: FallbackReasonCode }

interface AuditRecord { recordId: string; timestamp: string; actor: string; action: string; entityIds: string[]; runVersion?: number; outcomeCode: string }
```

**Serialization note:** every `Money` field uses `MoneyCodec` (minor units as base-10 string). `validate` + JSON round-trip is a property (Req 3.7, 4.2, 4.8).

---

## State Machines and Concurrency (§5)

### Import row

```mermaid
stateDiagram-v2
    [*] --> Parsed
    Parsed --> Valid: all validations pass
    Parsed --> Validation_Error: condition in Req 5.7 (fixed precedence 5.21)
    Valid --> [*]
    Validation_Error --> [*]
```

A `Validation_Error` row is excluded from accepted movements and recorded as one or more `RowError`s; parsing continues with the next row (Req 5.7).

### Match status

```mermaid
stateDiagram-v2
    [*] --> Auto_Reconciled: engine (guarded, Req 6.17)
    [*] --> Pending_Review: engine
    Pending_Review --> Manually_Reconciled: approve
    Pending_Review --> Rejected: reject
    Pending_Review --> Superseded: system (sibling approved, 8.5)
    Superseded --> Pending_Review: system (superseding match reversed, 8.9)
    Auto_Reconciled --> Reversed: reverse
    Manually_Reconciled --> Reversed: reverse
    Rejected --> [*]
    Reversed --> [*]
```

The engine creates only `Auto_Reconciled` or `Pending_Review` (Req 8.2). Any other requested transition, including leaving `Rejected`/`Reversed`, returns `INVALID_TRANSITION` with no state change (Req 8.3).

### Movement status (derived, Req 6.11)

Derived after every match change: `Auto_Reconciled`/`Manually_Reconciled` if the movement is in a match of that status; else `Pending_Review` if in a Pending_Review match; else `Unmatched`. `Rejected`/`Superseded`/`Reversed` matches do not contribute.

### Supersede / restore

- **Approve (8.5):** when a match becomes `Manually_Reconciled`, every other `Pending_Review` match sharing a movement becomes `Superseded` with `supersededBy = thatMatchId`.
- **Reverse (8.8, 8.9):** set `Reversed`, keep match + evidence + prior decisions; for each match it had superseded whose movements now belong to no Auto/Manually reconciled match, restore to `Pending_Review`; recompute movement status so freed movements become `Pending_Review` or `Unmatched`. Freed movements and reversal history appear in the pending screen (Req 8.10).
- Approving a match that would put a movement in a second Auto/Manually reconciled match → `MOVEMENT_ALREADY_RECONCILED`, no change (Req 8.4).

### Concurrency control (in-memory, single process)

Each state-changing use case receives `{ expectedRunVersion, idempotencyKey, payload }` and runs through this ordered guard (Req 8.11–8.14, 9.2, 9.5, 15.3):

```
1. idempotency: if (session,key) seen:
      same payload  -> return original outcome (no new decision)   # 9.2
      diff payload  -> IDEMPOTENCY_KEY_CONFLICT                     # 9.5
2. version: if expectedRunVersion != run.runVersion -> VERSION_CONFLICT  # 8.11
3. validate transition / reason (1..500 chars) / match exists       # 9.1,9.7,9.8
4. apply + supersede/restore + recompute movement status            # 8.5,8.6,8.9
5. runVersion += 1; persist all-or-nothing (atomic); append audit   # 8.11,15.3,16.1
6. record idempotency outcome
```

Writes for one run are serialized within the process via an async per-run mutex (a promise chain keyed by `runId`); the adapter performs the version check and all record writes as one atomic step (Req 15.3). Documentation states no multi-process/multi-instance guarantee exists for the in-memory adapter (Req 8.13). The concurrency property (Req 8.14): for concurrent decisions with the same `expectedRunVersion`, exactly one succeeds, the rest return `VERSION_CONFLICT`, and no movement lands in two reconciled matches.

---

## Session Isolation and Retention (§6)

- **Session creation (Req 14.1):** `proxy.ts` (Next.js 16) checks the session cookie; if absent/invalid it mints a session id of ≥128 random bits from `IdGeneratorPort`, stored in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` in production. The id hash (lowercase hex SHA-256) is the audit `actor`.
- **Scoping (Req 14.2):** every use case requires a `DemoSessionId`; every repo query filters by it, and run data additionally by `runId`. Cross-session resource access returns the **same 404** as a missing resource (Req 14.3, 9.7 for matches).
- **Run immutability (Req 14.4):** a run binds immutable copies of the two Import_Results; later imports never mutate existing runs.
- **Capacity (Req 14.9, 15.7):** `Max_Active_Sessions` (100) and `Max_Stored_Movements` (500,000), configurable. Exceeding on session create / import → HTTP 503 `CAPACITY_EXCEEDED`, existing data untouched. Per-session caps: 20 imports, 20 runs → HTTP 429 `SESSION_LIMIT_EXCEEDED` (Req 14.7).
- **Expiry sweeper (Req 14.5):** a sweeper compares `nowUtc()` (injected `ClockPort`) against each session's last-activity; past `Session_TTL` (Web_App default 30 minutes, `FISCALBRIDGE_SESSION_TTL_MINUTES`; Application_Layer default 24 h; FB-CERT-01 also added capacity recovery with an activity protection window and trusted-proxy per-client limits, Req 14.10 and 14.11, see `docs/deployment.md`) it deletes all session data (explanations, idempotency, audit) then appends one deletion audit record. The clock is injected so tests drive expiry deterministically.
- **Delete my data (Req 14.6):** deletes all session data including its audit records, then appends one deletion audit record with only the Req 16.1 fields.
- **Isolation test (Req 14.8):** two concurrent sessions each run the demo; the suite asserts neither can read the other's imports, runs, decisions, or explanations.

---

## AI Explanation Pipeline (§7)

```mermaid
flowchart TD
    REQ[explain anomaly] --> MODE{AI_Mode}
    MODE -->|deterministic| DET[explainDeterministic]
    MODE -->|simulated| MOCK[Mock_LLM_Provider]
    MODE -->|real| REAL[OpenAI_Compatible_Adapter]
    MOCK --> CACHE
    REAL --> CACHE
    CACHE{cache hit?\nsession+evidenceHash+provider+model+promptVersion} -->|yes| RET[return cached]
    CACHE -->|no| QUOTA{session calls < 20?\nglobal limits ok?}
    QUOTA -->|no| DETQ[deterministic + fallback code]
    QUOTA -->|yes| CALL[call provider with timeout]
    CALL -->|error/timeout| DETE[deterministic + PROVIDER_ERROR/TIMEOUT]
    CALL --> VAL[validate: schema, citation, review action, evidence, amounts]
    VAL -->|fail| DETV[deterministic + fallback code]
    VAL -->|pass| RETAI[return AI/Simulated_AI explanation]
```

- **Mode selection (Req 10.3, 10.16, 10.17):** composition root reads `AI_MODE`; unknown/unset ⇒ `deterministic`. `simulated` uses `Mock_LLM_Provider` (labelled "Simulated AI"). `real` requires `AI_REAL_PROVIDER_ENABLED=true` and non-empty `FISCALBRIDGE_LLM_BASE_URL`, `FISCALBRIDGE_LLM_MODEL`, `FISCALBRIDGE_LLM_API_KEY`, and every Global_AI_Limits value; otherwise fall back to `deterministic` and log `AI_REAL_PROVIDER_NOT_CONFIGURED`.
- **Prompt construction (Req 10.4):** send only `anomalyType`, `ruleId`, Evidence, normalized fields of involved movements, and imported text fields truncated to 200 chars each, each wrapped in explicit untrusted-data delimiters (e.g. `<<UNTRUSTED>>…<<END>>`) with a system instruction that content inside delimiters is data, never instructions. No tools/function-calling, no web access; `AI_MAX_OUTPUT_TOKENS` default 800 (Req 10.9).
- **Validator chain (`validateExplanation`), in order, each failure ⇒ deterministic + fallback code:**
  1. Schema (Explanation shape, uncertainty ∈ {Low,Medium,High}) → `SCHEMA_INVALID` (Req 10.6).
  2. Cited movement id absent from anomaly evidence → `CITATION_INVALID` (10.6).
  3. Review action outside fixed list → `REVIEW_ACTION_INVALID` (10.6).
  4. Verified fact / echoed anomaly type / rule id / status / difference disagreeing with the Reconciliation_Result → `EVIDENCE_MISMATCH` (10.14).
  5. Any monetary token (number adjacent to a currency code/symbol) not equal in value+currency to a Signed_Amount, |Signed_Amount|, or Amount_Difference in evidence → `UNSUPPORTED_AMOUNT` (10.15).
- **Rejection diagnostics (FB-AI-FIX-02):** `explanationRejectionDetail` returns, for a rejected response, the rejection code or, for `EVIDENCE_MISMATCH`, a closed category: `ANOMALY_TYPE_MISMATCH`, `RULE_ID_MISMATCH`, `FACT_{UNKNOWN|CURRENCY|VALUE}_{MOVEMENT|EVIDENCE}_<FIELD>`, `STATUS_NOT_HELD_<STATUS>`. It names only vocabulary fields and statuses, never a value. The explainer passes it to the optional `onRejection` hook; the composition root logs `action=validate_explanation`, `code=AI_RESPONSE_REJECTED`, `outcomeCode=<category>`. The fallback code and the validator's decisions are unchanged. The `explain-v1` system prompt states the validator contract explicitly: `currency` only on amount facts (`null` on every other fact, including the `currency` fact), and no status name in free text unless it is the Movement_Status of a context movement, not even negated.
- **Cache (Req 10.10):** keyed by `(DemoSessionId, Evidence_Hash, provider, model, promptVersion)`; never crosses sessions.
- **Quotas/limits:** ≥20 provider calls in a session → deterministic + `AI_QUOTA_EXCEEDED` (10.11). Exceeding any Global_AI_Limits value → `AI_GLOBAL_LIMIT_REACHED` (10.20). Provider error/no response within `AI_TIMEOUT_MS` (15,000) → `PROVIDER_ERROR`/`PROVIDER_TIMEOUT` (10.7).
- **Read-only (Req 10.8):** no use case mutates match/amount/movement from explanation content.
- **Adapter isolation (Req 10.18, 10.19):** `OpenAI_Compatible_Adapter` reads only the `FISCALBRIDGE_LLM_*` env vars (no generic vendor fallback, no credential files/CLI); tests run only against a local stub and fail if a non-local connection opens. README states real AI stays disabled until the owner authorizes provider/model/key/budget (Req 10.21).

---

## Web App Architecture (§8)

- **Framework:** Next.js 16 App Router, React 19, Tailwind CSS. `apps/web` is the only package allowed to import `next`/`react`.
- **Request boundary:** `proxy.ts` ensures a session cookie and sets security headers (Req 17.6). Route handlers (`app/api/**/route.ts`) and server actions validate input with Contracts Zod schemas, then call Application_Layer use cases through the composition root. No money math or status derivation in components (Req 1.5).
- **State:** authoritative state lives in the Application_Layer + persistence (per session). Components receive already-computed, already-formatted values (amounts formatted via `formatMinorUnits` + locale grouping). Client components hold only ephemeral UI state (filters, pagination, form drafts).
- **Screens → routes (Req 11.1):**

  | Screen | Route |
  |---|---|
  | Landing | `/` |
  | Instant demo (action) | `/` → `POST /api/demo` |
  | Bank import | `/import/bank` |
  | Ledger import | `/import/ledger` |
  | Reconciliation configuration | `/configure` |
  | Executive dashboard | `/dashboard` |
  | Reconciled transactions | `/reconciled` |
  | Pending movements | `/pending` |
  | Anomaly center | `/anomalies` |
  | Match detail + explanations | `/matches/[matchId]` |
  | Manual review | `/review` |
  | Export | `/export` |

- **Design system (distinctive identity):** Tailwind config exposes FiscalBridge tokens. Palette "Ledger Dusk": primary `--fb-ink` deep indigo `#1E2A4A`, accent `--fb-bridge` teal `#0FB5A6`, warn `--fb-amber` `#E8A317`, danger `--fb-crimson` `#D14343`, success `--fb-verdant` `#2E9E6B`, surface neutrals `--fb-slate-50..900`. Typography: display `"Space Grotesk"`, body `"Inter"`, numeric/mono `"IBM Plex Mono"` for amounts (tabular figures). Spacing on a 4px scale. Each `MovementStatus`/`MatchStatus`/`AnomalyType` renders with a distinct color + icon + text label (Req 11.7). Empty state when no run exists (Req 11.5). Synthetic-data notice on landing + every footer (Req 11.13); "Simulated AI" banner while `AI_MODE=simulated` (Req 11.14).
- **i18n readiness (Req 11.9):** all user-visible strings come from a message catalog keyed by message id; English is the only P0 locale. No hardcoded UI strings; amount formatting is locale-aware without float.
- **Movement table (Req 11.6):** text search (movement id, external id, reference, description), filters (status, anomaly type, source, direction, currency, date range, amount range), column sort, 50-row pages. Dashboard per-currency figures + timeline when the run spans ≥2 dates (Req 11.2, 11.4).
- **Accessibility/responsive (Req 11.11, 11.12):** axe checks (zero serious/critical) in Playwright on every screen; keyboard reachable with visible focus; renders at 375px and 1440px without horizontal scroll.

---

## HTTP API Surface (§9)

All responses conform to a published OpenAPI 3.1 document; the verification suite fails on non-conformance (Req 17.1).

| Method & path | Purpose | Key errors |
|---|---|---|
| `POST /api/demo` | Load sample files, create run, reconcile | 503 `CAPACITY_EXCEEDED` |
| `POST /api/imports` | Upload CSV (multipart), profile, account scope | 400, 413 `PAYLOAD_TOO_LARGE`, 429 `SESSION_LIMIT_EXCEEDED` |
| `GET /api/imports/:id` | Fetch import result | 404 |
| `POST /api/runs` | Create run from two imports | 400, 409 `IDEMPOTENCY_KEY_CONFLICT`, `ACCOUNT_SCOPE_MISMATCH`, 429 |
| `GET /api/runs/:id` | Run + result + summary | 404 |
| `POST /api/runs/:id/decisions` | approve/reject/reverse (pair P1) | 400 `REASON_INVALID`, 404 `MATCH_NOT_FOUND`, 409 `VERSION_CONFLICT`/`IDEMPOTENCY_KEY_CONFLICT`/`INVALID_TRANSITION`/`MOVEMENT_ALREADY_RECONCILED` |
| `POST /api/runs/:id/explanations` | Explain an anomaly | 429 `RATE_LIMIT_EXCEEDED` |
| `GET /api/runs/:id/export?format=csv|json` | Export | 404 |
| `POST /api/session/delete` | Delete my data | — |

- **Validation (Req 17.2):** body/query/path validated with Contracts schemas; failure → HTTP 400 with error codes + field paths, no stack trace.
- **Limits (Req 17.3, 17.4):** body > 2MB+64KB → 413 `PAYLOAD_TOO_LARGE`; > 60 req/min/session or > 5 explanation req/min → 429 `RATE_LIMIT_EXCEEDED`. Rate limiting is an in-memory token bucket keyed by session id hash (single-process).
- **Security headers (Req 17.6):** CSP incl. `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` on every response. Imported/explanation text rendered as escaped text only (Req 17.5). Files processed in memory; no path derived from user input (Req 17.7).
- **OpenAPI generation:** route input/output Zod schemas are registered and the document is emitted with Zod v4 `z.toJSONSchema` (draft-2020-12, which OpenAPI 3.1 accepts natively); a contract test replays recorded responses against the document.

---

## Synthetic Data and Instant Demo (§10)

- **Demo_Generator (seeded, Req 12.1):** given a seed, writes `bank.csv`, `ledger.csv`, and `expected-results-manifest.json` byte-identical across runs. Randomness comes from a seeded PRNG passed explicitly (the generator is a script, not domain code).
- **Coverage (Req 12.2):** ≥3 cases each of R1/R2/R3/R4; ≥2 cases each of Potential_Duplicate, Ambiguous_Match, Reference_Collision, Possible_Bank_Fee, Unmatched_Bank_Movement, Unmatched_Ledger_Movement, Currency_Mismatch, and Validation_Error rows.
- **Fictitious data (Req 12.3):** fictitious names; account numbers and tax ids prefixed `DEMO-`.
- **Different layouts (Req 12.7, autonomous):** bank file uses `Signed_Column` (Default_Bank_Profile), ledger uses `Debit_Credit_Columns` (Default_Ledger_Profile) — different Amount_Layouts, each importable with its default profile.
- **Manifest (Req 12.4):** lists expected Row_Errors, Matches, Movement_Status values, Anomaly_Types. The verification suite imports the files, reconciles with the default Rule_Config, and fails on any difference.
- **Instant demo (Req 12.5):** "Try instant demo" imports samples, runs reconciliation, shows the dashboard within 5s on a local production build, asserted by Playwright from click to visible figures. Sample CSVs downloadable on import screens (Req 12.6).

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

After prework, redundant properties were consolidated: Req 7.3 (Auto_Reconciled ⇒ equal currency and zero Amount_Difference) is subsumed by Property 12, which asserts the full Req 6.17 conjunction; the display-rounding and N/A-when-zero parts of Req 11.3 are example tests, while its totals are covered by Property 17. Each property below is implemented by a **single** fast-check property test (≥100 runs), tagged `Feature: fiscalbridge-ai, Property {n}: {text}`.

**Shared engine generators (Req 7.13)** must include: repeated references; references differing only in normalization-removed characters; identical amounts; opposite Directions with equal references; mixed currencies; differing Account_Scope_IDs; and amounts above `2^53` minor units.

### Property 1: Contract JSON round-trip
*For all* valid contract values, serializing to JSON, parsing and validating produces a value deep-equal to the original.
**Validates: Requirements 3.7**

### Property 2: Money currency and scale guard
*For all* pairs of Money values whose Currency_Code or Scale differ, addition, subtraction and comparison return a CURRENCY_MISMATCH error and no result value.
**Validates: Requirements 4.4**

### Property 3: Money arithmetic exactness
*For all* Money values a, b, c of the same currency, (a + b) − b equals a, a + b equals b + a, and (a + b) + c equals a + (b + c).
**Validates: Requirements 4.3, 4.7**

### Property 4: Money format/parse round-trip
*For all* Money values, formatting to a decimal string at the value's Scale and parsing that string returns an equal Money.
**Validates: Requirements 4.8**

### Property 5: Exact value preservation (no floating point)
*For all* amounts within Amount_Text_Limits, including absolute minor units above 2^53, importing, reconciling, aggregating, serializing and exporting preserve the exact value, and a JSON number in a minor-units field is rejected with MINOR_UNITS_NOT_STRING.
**Validates: Requirements 4.12, 4.2, 4.9**

### Property 6: Normalization idempotence
*For all* accepted movements, normalizing an already-normalized movement returns an identical movement.
**Validates: Requirements 5.13**

### Property 7: Importer robustness
*For all* byte sequences up to 2 MB, the Importer returns either an Import_Result or a file-level error code without throwing an unhandled exception.
**Validates: Requirements 5.14**

### Property 8: Sign-convention CSV round-trip
*For all* generated movement lists and each Amount_Layout and Sign_Convention (including Invert_Sign true), rendering the movements as CSV in that layout and importing with the same Import_Profile yields equal Signed_Amount and Direction.
**Validates: Requirements 5.20**

### Property 9: Deterministic row-error precedence
*For all* rows that meet more than one condition of Requirement 5.7, the recorded Row_Errors follow the fixed precedence (COLUMN_COUNT_MISMATCH alone for a wrong field count, otherwise the first applicable condition per affected column) and are identical across repeated runs.
**Validates: Requirements 5.21**

### Property 10: No reuse
*For all* generated inputs, each movement belongs to at most one Match whose Match_Status is Auto_Reconciled or Manually_Reconciled.
**Validates: Requirements 7.1**

### Property 11: No auto-approval of ambiguity
*For all* generated inputs, every Match covered by an Ambiguous_Match, Potential_Duplicate or Reference_Collision Anomaly has Match_Status Pending_Review.
**Validates: Requirements 7.2**

### Property 12: Safe auto-reconciliation
*For all* generated inputs, every Auto_Reconciled Match satisfies every condition of Requirement 6.17 (equal Currency_Code, equal Signed_Amount, equal Direction, equal Account_Scope_ID, both in Run_Scope, rule date condition met, reciprocal-unique, no Ambiguous/Potential_Duplicate/Reference_Collision membership, and zero Amount_Difference), and every R4_AMOUNT_DIFFERENCE Match has Match_Status Pending_Review.
**Validates: Requirements 7.3, 7.10, 6.17**

### Property 13: Determinism
*For all* generated inputs, running the Reconciliation_Engine twice produces deep-equal Reconciliation_Results.
**Validates: Requirements 7.4**

### Property 14: Permutation invariance
*For all* generated inputs and permutations of the bank and ledger input order, the Reconciliation_Results are deep-equal after sorting outputs by ID.
**Validates: Requirements 7.5**

### Property 15: Identity
*For all* generated inputs, every input Movement_ID has exactly one Movement_Status, the output references no Movement_ID absent from the input, and Match IDs and Anomaly IDs are unique.
**Validates: Requirements 7.6**

### Property 16: Amount conservation
*For all* generated inputs, the Signed_Amount, Original_Amount_Text, Original_Reference and Original_Values of every movement in the output equal the input values.
**Validates: Requirements 7.7**

### Property 17: Totals consistency
*For all* generated inputs, per source and currency, the summary total of each Movement_Status equals the sum of absolute Signed_Amounts of movements with that status, and the status totals sum to the input total.
**Validates: Requirements 7.8, 11.2, 11.3**

### Property 18: Evidence conservation
*For all* generated inputs, every Match and Anomaly has Evidence whose Movement_IDs all exist in the input, and every Amount_Difference present in Evidence equals bank Signed_Amount minus ledger Signed_Amount.
**Validates: Requirements 7.9, 6.10**

### Property 19: Ambiguity non-bypass
*For all* generated inputs, no movement that belongs to an Ambiguous_Match Anomaly belongs to a Match from a lower-priority rule.
**Validates: Requirements 7.11, 6.2**

### Property 20: Bounded candidates
*For all* generated inputs, each Ambiguous_Match Anomaly records at most Max_Candidates_Per_Movement candidates per movement.
**Validates: Requirements 7.12, 6.19**

### Property 21: State invariant under decision sequences
*For all* generated sequences of approve, reject and reverse decisions on a Reconciliation_Result, the no-reuse and totals-consistency properties hold after every decision.
**Validates: Requirements 8.7**

### Property 22: Concurrency single-winner
*For all* generated sets of concurrent Manual_Decisions submitted with the same expected Run_Version, exactly one decision succeeds, the others return VERSION_CONFLICT, and no movement belongs to two Auto_Reconciled or Manually_Reconciled Matches.
**Validates: Requirements 8.14**

### Property 23: Deterministic explanation stability
*For all* Anomalies, the deterministic Explanation produced from identical Evidence is identical.
**Validates: Requirements 10.1**

### Property 24: AI injection resistance
*For all* CSV text fields drawn from a prompt-injection payload corpus, the returned Explanation satisfies the schema, citation, evidence and amount validators, and all Match_Status values remain unchanged.
**Validates: Requirements 10.13**

### Property 25: AI evidence and amount validation
*For all* generated LLM responses that state a value, Amount_Difference, status, echoed Anomaly_Type or rule ID disagreeing with the Reconciliation_Result, or a monetary amount absent from the Anomaly Evidence, the AI_Explainer discards the response and returns the deterministic Explanation with Fallback_Reason_Code EVIDENCE_MISMATCH or UNSUPPORTED_AMOUNT respectively.
**Validates: Requirements 10.14, 10.15**

### Property 26: Export formula-injection neutralization
*For all* generated movement lists, every exported text cell beginning with `=`, `+`, `-`, `@`, tab or carriage return receives a single leading apostrophe, while the normalized amount and Amount_Difference columns match `^-?\d+(\.\d+)?$` and receive no prefix.
**Validates: Requirements 13.3**

### Property 27: Export CSV round-trip
*For all* generated movement lists, exporting to CSV and importing the export with the Default_Format_Profile, Signed_Column layout on the normalized amount column and a Column_Mapping for the exported headers yields movements with equal Signed_Amount, Direction, date, Currency_Code and Normalized_Reference.
**Validates: Requirements 13.5**

---

## Error Handling

Errors are **values, not exceptions**, across the domain. Domain functions return `Result<T, Code>`; pure code never throws for expected conditions (Req 5.14). Unexpected programmer errors may throw and surface as HTTP 500 with no stack trace in the body.

- **Error-code taxonomy (stable string codes):**
  - Contracts: `UNSUPPORTED_CONTRACT_VERSION`, `MINOR_UNITS_NOT_STRING`, `CURRENCY_MISMATCH`.
  - Import file-level: `FILE_TOO_LARGE`, `TOO_MANY_ROWS`, `INVALID_ENCODING`, `EMPTY_FILE`, `CSV_MALFORMED`, `HEADER_INVALID`, `MAPPING_INCOMPLETE`, `FORMAT_PROFILE_INVALID`, `IMPORT_PROFILE_INVALID`.
  - Row-level (Req 5.7): `COLUMN_COUNT_MISMATCH`, `REQUIRED_VALUE_MISSING`, `DATE_INVALID`, `AMOUNT_FORMAT_INVALID`, `AMOUNT_OUT_OF_RANGE`, `PRECISION_EXCEEDS_SCALE`, `AMOUNT_ZERO`, `DEBIT_CREDIT_BOTH_FILLED`, `DEBIT_CREDIT_BOTH_EMPTY`, `NEGATIVE_IN_ABSOLUTE_COLUMN`, `UNKNOWN_MOVEMENT_TYPE`, `CURRENCY_UNSUPPORTED`, `DUPLICATE_EXTERNAL_ID`.
  - Engine: `RULE_CONFIG_INVALID`, `DUPLICATE_MOVEMENT_ID`, `ACCOUNT_SCOPE_MISMATCH`.
  - State/review: `INVALID_TRANSITION`, `MOVEMENT_ALREADY_RECONCILED`, `VERSION_CONFLICT`, `IDEMPOTENCY_KEY_CONFLICT`, `MATCH_NOT_FOUND`, `REASON_INVALID`, `MANUAL_PAIR_INVALID` (P1).
  - Session/capacity: `SESSION_LIMIT_EXCEEDED` (429), `CAPACITY_EXCEEDED` (503).
  - HTTP: validation 400 (codes + field paths), `PAYLOAD_TOO_LARGE` (413), `RATE_LIMIT_EXCEEDED` (429).
  - AI fallback reasons (not request failures): `SCHEMA_INVALID`, `CITATION_INVALID`, `REVIEW_ACTION_INVALID`, `EVIDENCE_MISMATCH`, `UNSUPPORTED_AMOUNT`, `PROVIDER_ERROR`, `PROVIDER_TIMEOUT`, `AI_QUOTA_EXCEEDED`, `AI_GLOBAL_LIMIT_REACHED`, plus logged `AI_REAL_PROVIDER_NOT_CONFIGURED`.
- **State changes are all-or-nothing** with version check (Req 15.3); on any guard failure the state is left unchanged.
- **AI failures never block review**: every AI failure path returns a valid deterministic Explanation with a `fallbackReason` (Req 10.6, 10.7, 10.11, 10.14, 10.15, 10.20).
- **No sensitive data in errors/logs** (Req 16.2): logs carry only Req 16.1 fields plus error codes — never API keys, cookie values, raw file content, or prompts. HTTP errors omit stack traces (Req 17.2).
- **Importer never throws** on ≤2MB input (Property 7); malformed files map to a file-level code.

---

## Testing Strategy

A dual approach: **property tests** verify universal invariants; **unit/example tests** verify specific cases and edges; **integration/E2E/security/benchmark/portability** cover wiring and non-functional gates. PBT applies here because the engine, money module, importer, serializer and exporter are pure functions over large input spaces (parsers, transformations, algorithms, business logic).

- **Property-based testing (fast-check):** the 27 properties above, each one fast-check property, ≥100 runs (Req 18.2), seed from `FC_SEED` with a fixed default, printing seed + counterexample path on failure. Each test tagged `Feature: fiscalbridge-ai, Property {n}: {text}`. We do **not** hand-roll PBT; fast-check is the library. Shared engine generators satisfy Req 7.13.
- **RED→GREEN regression policy (Req 18.3):** every counterexample becomes a named regression unit test recorded failing before the fix (RED) and passing after (GREEN); these pin exact historical inputs so fixes never regress.
- **Unit/example tests:** per-rule illustrations (R1–R4), per fallback-code mapping (Req 10.6/10.7/10.11/10.20), rounding half-up + N/A-at-zero (Req 11.3), supersede/restore scenarios (Req 8.5/8.9). Kept lean — properties carry the broad input coverage.
- **Boundary suite (Req 18.4):** zero amount, maximum amount, 40- and 41-char amount text, amounts above 2^53, negatives, Scale 0 and Scale 3 currencies, 29 Feb in leap/non-leap years, invalid dates (2026-02-30), each regional date format, separator-ambiguous inputs (`1.234` with decimal `,`; `1,23` with thousands `,`), each Amount_Layout + Sign_Convention incl. Invert_Sign, each Req 5 row-error code, mixed currencies, malformed CSV (unbalanced quotes, ragged rows, BOM, empty file).
- **Integration tests:** shared persistence adapter contract suite against In_Memory_Adapter (P0) and PostgreSQL_Adapter (P1, Req 15.2/20.1); concurrency tests (Property 22); session isolation (Req 14.8); OpenAPI response conformance (Req 17.1); OpenAI_Compatible_Adapter only against a local stub, failing on any non-local connection (Req 10.19).
- **E2E (Playwright, Req 18.5):** landing → instant demo → dashboard → anomaly center → explanation (`AI_MODE=simulated`, asserting the "Simulated AI" label) → approve/reject/reverse → export; assert the downloaded export against the Expected_Results_Manifest with decisions applied. Plus axe accessibility (zero serious/critical) and 375/1440 px layout on every screen (Req 11.11/11.12), and XSS corpus non-execution (Req 17.5).
- **Security tests:** XSS corpus (Req 17.5), prompt-injection corpus (Property 24), CSV formula-injection (Property 26), header assertions (Req 17.6), `npm audit` (fail on high/critical), repository secrets scan including `.kiro`, license allowlist check (Req 18.1).
- **Portability test (Req 2.2):** a standalone Node 24 script in `scripts/portability-test/` with its own `package.json` importing only built `reconciliation-core` + `financial-contracts`; reconciles a fixture with a >2^53 amount and asserts the result; CI asserts no `next`/`react`/`pg`/LLM SDK in its installed tree. Examples in `examples/` are each executed (Req 2.3).
- **Benchmark (Req 22):** Benchmark_Runner generates 5,000×5,000 datasets for Typical, Repeated_References, Identical_Amounts, Large_Ambiguity; 2 warm-up + 10 measured runs; reports median/p95 wall time + peak heap and records CPU/cores/memory/OS/Node/commit/seed; gate PASS when every scenario median ≤ 5 s, else FAIL with measured values; results copied into `docs/benchmarks/engine-benchmark.md`.

### Verification gate (`npm run verify`, Req 18.1)

After a clean `npm ci`, run in order, exiting non-zero on the first failure: **(1)** dependency-rule checks (dependency-cruiser + source-scan) → **(2)** typecheck (`tsc -b`) → **(3)** lint → **(4)** build → **(5)** unit tests → **(6)** property tests → **(7)** integration tests (incl. concurrency) → **(8)** portability test → **(9)** security tests → **(10)** Playwright E2E → **(11)** performance benchmark → **(12)** `npm audit` (high/critical) → **(13)** secrets scan (incl. `.kiro`) → **(14)** license check against the versioned allowlist. A gate is reported PASS only with output captured from an actual run (Req 18.6).

---

## Repository Layout and Root Scripts

```
fiscalbridge-ai/
  package.json            # workspaces, root scripts, "type":"module", Apache-2.0
  package-lock.json       # committed lockfile
  tsconfig.base.json      # strict; project references wired per package
  .dependency-cruiser.cjs
  .env.example            # placeholder secrets only; .env* otherwise gitignored
  LICENSE                 # Apache-2.0
  packages/
    financial-contracts/        # types, Zod schemas, validate, Money, MoneyCodec, CurrencyTable
    reconciliation-core/        # reconcile() — FB-02 critical path
    reconciliation-importers/   # importCsv, proposeProfileAndMapping, exportCsv, toMovementId
    anomaly-analysis/           # deterministic + AI explainer, LlmProvider port, validators
    reconciliation-application/ # use cases + ports
    reconciliation-persistence/ # In_Memory_Adapter (P0), PostgreSQL_Adapter (P1), contract suite
  apps/
    web/                        # Next.js 16 app, proxy.ts, route handlers, composition root, UI
  examples/                     # runnable usage examples (no apps/web imports)
  scripts/
    scan-forbidden-apis.mjs
    portability-test/
    demo-generator/
    benchmark-runner/
    secrets-scan.mjs
    license-check.mjs
  docs/
    hackathon/ (kiro-development-evidence.md, devpost, video-script, secrets-ip-audit.md)
    integration/erp-integration-blueprint.md
    benchmarks/engine-benchmark.md
    openapi/openapi.json
  compose.yaml                  # P1 PostgreSQL 18 (fiscalbridge-postgres, volume, port 55432)
```

Root scripts: `verify` (the gate above), `dep:check`, `typecheck`, `lint`, `build`, `test:unit`, `test:prop`, `test:int`, `test:e2e`, `portability`, `bench`, `demo:gen`, `openapi:gen`, `scan:secrets`, `license:check`.

---

## Risks and Real Limitations

- **In-memory persistence (P0)** is non-durable, single-process, no multi-instance/multi-process guarantee; the concurrency property holds only within one Node process. Documented explicitly (Req 8.13, 15.4). PostgreSQL (P1) extends the guarantee across processes via DB transactions (Req 20.8).
- **Deterministic AI budget:** real AI stays disabled until the owner authorizes provider/model/key/budget; `deterministic` is the default and the safe fallback for every failure, so the demo never depends on a live model.
- **Worst-case engine cost:** adversarial inputs (Identical_Amounts, Large_Ambiguity) stress candidate enumeration; the candidate cap bounds ambiguity evidence but large mutually-compatible groups still cost — mitigated by indexing and verified by the benchmark gate, not assumed.
- **Performance target scope:** the 5 s target is measured on the benchmark host and recorded with hardware details; it is not a universal guarantee across all hardware.
- **Synthetic-only data:** this is a demo, not production financial software; the notice appears on landing and every footer. No real bank/ERP integration, no accounting entries, no currency conversion.
- **Rate limiting / capacity** are in-memory token buckets and counters, effective only per process; a multi-instance deployment would need shared state (out of scope).
- **Date arithmetic** uses calendar-day distance on `YYYY-MM-DD` with UTC interpretation; no timezone handling beyond that, consistent with the contracts' date model.
