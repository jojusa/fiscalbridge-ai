# @fiscalbridge/reconciliation-persistence

Persistence adapters for the Ports of `@fiscalbridge/reconciliation-application`.
P0 ships the **In_Memory_Adapter**. The PostgreSQL_Adapter is P1.

> **In-memory storage is a demo facility.**
> - All data is **lost when the process restarts**.
> - It is **not durable enterprise storage**.
> - It works inside **one Node.js process** only. It gives **no multi-process,
>   multi-instance or distributed guarantees** (Requirements 8.13, 15.4).

## Public API

```ts
import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";

const persistence = createInMemoryAdapter({ limits: { maxActiveSessions: 100 } });
// persistence.sessions, .imports, .runs, .decisions, .idempotency, .explanations, .audit
// implement the PersistencePorts of reconciliation-application.
persistence.usage(); // { activeSessions, storedMovements, storedBytes }
```

| Export | Purpose |
|---|---|
| `createInMemoryAdapter(options?)` | Returns an `InMemoryAdapter`: every persistence Port plus `limits` and `usage()`. Invalid limits throw `RangeError` at startup. |
| `DEFAULT_CAPACITY_LIMITS`, `DEFAULT_MAX_STORED_BYTES`, `resolveCapacityLimits` | Capacity_Limits defaults and resolution. |
| `estimateBytes(value)` | The deterministic size measure used for the stored-bytes limit. |
| `CapacityLimits`, `CapacityUsage`, `InMemoryAdapter`, `InMemoryAdapterOptions` | Types. |

## Session scoping

Data lives in `Map`s keyed by Demo_Session ID; run data (Manual_Decisions,
`manual_decision` idempotency records) is also keyed by Run ID (Requirement
14.2). Another session's record is reported exactly like a missing one
(`undefined`, `RUN_NOT_FOUND`), so the HTTP layer can answer with the same 404.
Writes to a session that does not exist (never created, or erased) return
`SESSION_NOT_FOUND`.

## Atomicity

Every operation performs its checks and all of its writes synchronously within
the call, before the returned Promise settles. No `await` separates a check from
the write it guards, so no other operation of the same process can interleave.
Each operation first checks, copies and measures everything it will store, and
only then applies plain `Map` writes; an error therefore leaves every store
unchanged. Consequences:

- `runs.commitChange` checks, in order, `RUN_CHANGE_INVALID` → `RUN_NOT_FOUND` →
  `VERSION_CONFLICT` → `IDEMPOTENCY_KEY_REUSED` → `CAPACITY_EXCEEDED`, then stores
  the run, its Manual_Decisions, Audit_Log records and idempotency record together
  (Requirement 15.3). Of concurrent changes with the same expected Run_Version
  exactly one succeeds; the rest get `VERSION_CONFLICT` (Requirement 8.14).
- `runs.create` and `imports.insert` follow the check order documented on the Port.
- `sessions.deleteSessionData` erases the session's records from every store and
  appends the deletion Audit_Log record in the same step.

The Application_Layer also serializes the writes of one run with a per-run
mutex; the adapter does not depend on it.

## Capacity_Limits

| Limit | Default | Counts |
|---|---|---|
| `maxActiveSessions` | 100 | Sessions stored, from `create` until erased by `deleteSessionData` (the Session_TTL sweeper frees slots). |
| `maxStoredMovements` | 500,000 | Movements of every stored Import_Result **plus** the movements of the two Import_Result copies each Reconciliation_Run holds (Requirement 14.4). Counting the copies is conservative: they occupy memory too. |
| `maxStoredBytes` | 256 MiB | UTF-8 size of the JSON form of every stored record (sessions, imports, runs, decisions, idempotency records, Explanations, Audit_Log), with Minor_Units as base-10 strings. It is a deterministic data-volume measure, not exact heap usage; the in-heap size is several times larger, which is why the default is well below a typical Node.js heap. |

| `maxAuditRecordsPerSession` | 2,000 | Audit_Log records one live session may hold. A write that would exceed it returns `SESSION_LIMIT_EXCEEDED`, stores nothing and drops no earlier record (Requirement 16.4). |
| `maxStoredAuditRecords` | 50,000 | Audit_Log records across all sessions. A write that would exceed it returns `CAPACITY_EXCEEDED`. |
| `maxRetainedDeletionRecords` | 1,000 | Deletion Audit_Log records kept for erased sessions (at least 1). One record stays per erased session; when more erased sessions than this have one, the oldest records are dropped (retention-driven deletion, Requirement 16.3). Records of live sessions are never dropped by this bound. Without it, session churn or repeated deletions of unknown IDs would grow the Audit_Log without limit. |

Exceeding a limit returns `CAPACITY_EXCEEDED` and changes nothing
(Requirements 14.9, 15.7). Per-session limits (20 imports, 20 runs, the AI call
quota) are policy values passed in by the use cases and are checked in the same
atomic step (`SESSION_LIMIT_EXCEEDED`, `AI_QUOTA_EXCEEDED`).

One write is accounted but never refused for capacity: `sessions.touch` (its size changes by a few bytes at most).
`audit.append` is refused, never evicting, when the session or process Audit_Log limit or the stored-bytes limit
would be exceeded (Requirement 16.4); `audit.canAppend` answers the same question without writing, and
`imports.insert`, `runs.create` and `runs.commitChange` store their audit records in the same atomic step.
`usage().refusedAuditRecords` counts the records refused. The deletion record
appended by `deleteSessionData` is always stored, including for an unknown session,
even at the byte limit, and stays after the erasure as the trace of the deletion
until `maxRetainedDeletionRecords` newer deletion records push it out. Deleting the
same ID again replaces its record. Re-creating an erased ID moves its record back
into that session's live Audit_Log. `usage().retainedDeletionRecords` reports the count.

## Values in and out

- Arguments are trusted to be validated contract values (the Port precondition).
  The adapter stores a deep copy and returns deep copies, so callers can never
  mutate stored state, and values read back are deep-equal to the values written,
  including `bigint` Minor_Units above 2^53.
- No re-validation on read: nothing is deserialized, so the Requirement 3.6 check
  for database rows does not apply. The P1 PostgreSQL_Adapter validates rows with
  the contract schemas before returning them.
- Timestamps are compared as instants (`2026-01-01T00:00:00Z` equals
  `2026-01-01T00:00:00.000Z`) without `Date`. An unreadable retention cutoff never
  deletes anything (`SESSION_ACTIVE`; `listInactiveSince` returns no IDs).

## Adapter contract suite

`test/contract/persistence-contract.ts` exports
`definePersistenceContractSuite(name, factory, { supportsCapacityLimits? })`, a
Vitest suite that checks only the behaviour promised by the Port TSDoc: session
isolation for every repository, atomic version-checked run writes
(`VERSION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `RUN_CHANGE_INVALID`, single winner
under concurrency), the append-only Audit_Log, session erasure, import dedupe,
per-session limits, the AI call quota, Capacity_Limits, exact `bigint` amounts
above 2^53 and copy-on-read/write. The factory returns a fresh adapter
(`{ ports, cleanup? }`) for given `limits`. `test/contract/in-memory.contract.int.test.ts`
runs it against the In_Memory_Adapter (`npm run test:int`); the P1
PostgreSQL_Adapter registers the same suite (Requirement 20.1). The suite is
test code and is not part of the package's public entry.

## Dependencies

Only `@fiscalbridge/financial-contracts` (runtime) and
`@fiscalbridge/reconciliation-application` (Port types). No database driver in P0.

License: Apache-2.0.
