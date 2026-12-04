# @fiscalbridge/reconciliation-application

Use cases and ports of FiscalBridge AI. It connects the importers, the engine and the explainer to persistence through ports, and owns sessions, idempotency, optimistic Run_Version checks, the Match state machine around `applyDecision`, queries for every screen, export and the Audit_Log.

> Demo with synthetic data. Not production financial software.

Depends on `financial-contracts`, `reconciliation-core`, `reconciliation-importers` and `anomaly-analysis` (and `zod` for query input). No Node.js built-in module, no Next.js, React, database driver, ORM or LLM SDK. Time and randomness enter only through `ClockPort` and `IdGeneratorPort`.

## Ports

Defined in `src/ports.ts` and typed only with Contracts types and TypeScript built-ins. `reconciliation-persistence` implements them (In_Memory_Adapter in P0).

| Port | Responsibility |
|---|---|
| `SessionRepo` | Demo_Sessions: create with Max_Active_Sessions, touch, list inactive, guarded atomic deletion of all session data. |
| `ImportResultRepo` | Import_Results with the idempotent re-import key and Max_Stored_Movements. |
| `RunRepo` | Reconciliation_Runs; `commit` checks the expected Run_Version and stores every record of the change or none. |
| `ManualDecisionRepo`, `IdempotencyRepo`, `ExplanationRepo`, `AuditLogRepo` | Decisions, Idempotency_Key outcomes, cached Explanations and AI call counters, audit records. |
| `ClockPort`, `IdGeneratorPort` | `nowUtc()` ISO 8601 UTC; `sessionId()`, `recordId()`. |
| `PersistencePorts` | All repositories together. |

## Use cases

Every use case takes its dependencies first and a Demo_Session ID in its input, and returns `Result<T, Code>`. Every query filters by session and, for run data, by Run ID; another session's resource answers the same `*_NOT_FOUND` as a missing one.

| Use case | Notes |
|---|---|
| `createSession`, `touchSession`, `sweepExpiredSessions`, `reclaimIdleSession`, `deleteSessionData` | Session_TTL expiry and "Delete my data" erase everything and append one deletion audit record. `reclaimIdleSession` frees one Max_Active_Sessions slot from the least recently active session idle past a protection window (Requirement 14.10). |
| `importMovements` | Import with the 20-imports-per-session limit; same file hash + profile fingerprint + Account_Scope_ID + source returns the existing Import_Result (`created: false`). |
| `createRun` | Runs `reconcile` on immutable copies of two imports; Idempotency_Key replay or `IDEMPOTENCY_KEY_CONFLICT`; 20 runs per session; `ACCOUNT_SCOPE_MISMATCH`. |
| `approveMatch`, `rejectMatch`, `reverseMatch` | Idempotency_Key first, then the expected Run_Version (`VERSION_CONFLICT`), then all records atomically; Run_Version + 1. Reversal keeps the Match, its Evidence and earlier decisions. One `KeyedMutex` per process serializes decisions per run. |
| `getRun`, `listRuns`, `getImport`, `getDashboard`, `listMovements`, `listPendingMovements`, `getMatchDetail`, `listMatches`, `listAnomalies` | Views for the web screens: per-currency figures, timeline, 50-row pages with search, filters and sorting (`MovementQuerySchema`, `MatchQuerySchema`, …). Amounts are Money plus an exact decimal string. |
| `currencyIndicators`, `countSplit`, `amountSplit`, `formatBps`, `countBps`, `FULL_BPS` | Chart indicators of the dashboard in basis points, computed with bigint; no value across currencies or scales. |
| `exportRun`, `exportFileName`, `EXPORT_FORMATS` | CSV or JSON export of the current run state with decisions applied. |
| `requestExplanation` | Deterministic, simulated or real explanation through the injected `AiExplainer` (`null` = deterministic). Audited; never changes the run. |

`testing` exports the deterministic test doubles `FixedClock` and `SequentialIdGenerator`, used by the tests and the examples.

## Usage

`examples/src/in-memory-review-session.ts` (runnable with `npm run examples:run`) runs a full review session against the In_Memory_Adapter: create session, import both demo CSVs, repeat an import (deduplicated), create a run and replay it, read the dashboard, approve, replay, refuse a stale version, reverse, explain, export and delete the session data. Wiring:

```ts
import { createSession, importMovements, testing } from "@fiscalbridge/reconciliation-application";
import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";

const adapter = createInMemoryAdapter();
const clock = new testing.FixedClock("2026-12-01T08:00:00.000Z");
const ids = new testing.SequentialIdGenerator("example");
const created = await createSession({ sessions: adapter.sessions, clock, ids });
// importMovements({ imports: adapter.imports, audit: adapter.audit, clock, ids }, { sessionId, source, bytes, profile, accountScopeId })
```

In the Web_App, `apps/web/src/server/composition.ts` is the only composition root: it applies the ports once and route handlers pass request inputs only.

## License

Apache License 2.0. See the repository `LICENSE` file.
