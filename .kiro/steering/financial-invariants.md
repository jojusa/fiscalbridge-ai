---
inclusion: always
---

# Financial Invariants (non-negotiable)

These rules override convenience, speed and style. If a task conflicts with one, stop and ask the owner.

## 1. Exact money

- Money is `{ minorUnits: bigint; currency; scale }`. Scale comes from the Currency_Table (fixed per process).
- Never hold an amount in a JavaScript `number`. Never call `parseFloat`, `Number.parseFloat`, `Number(...)` on amount text, or `toFixed`. Use bigint minor units or decimal strings only, during parsing, comparison, aggregation, serialization and display.
- JSON carries minor units as base-10 strings; a JSON number in a minor-units field is rejected with `MINOR_UNITS_NOT_STRING`.
- Arithmetic and comparison only within one Currency_Code and Scale; otherwise `CURRENCY_MISMATCH` and no value. No exchange rates.
- Amounts above 2^53 minor units must survive import, reconcile, aggregate, serialize, export and persist unchanged (PostgreSQL uses `NUMERIC(38,0)`, never `BIGINT` or float).
- Keep Original_Amount_Text, Original_Reference and Original_Values next to normalized values. Approving a match with a non-zero Amount_Difference changes no amount and creates no adjusting movement.

## 2. Pure core

`reconciliation-core` and `financial-contracts` never reference `fetch`, any `node:` module, `process.env`, `Date.now`, zero-argument `new Date()` or `Math.random`. The engine is a pure function `(bank, ledger, ruleConfig) → Result`. IDs derive from content; candidate selection and output order are independent of input order.

## 3. Hashing (owner adjustment, binding)

- Never hand-roll cryptography. Use `sha256` from `@noble/hashes` (maintained, audited, works without `node:` modules) for Movement_ID, file content hash, profile fingerprint, Match/Anomaly IDs, Evidence_Hash and session ID hash.
- The hashing dependency must keep `reconciliation-core` and `financial-contracts` free of Node.js and Next.js. Canonical JSON (sorted keys) before hashing.

## 4. Deduplication (owner adjustment, binding)

- **Idempotent re-import:** same file content hash + same Import_Profile fingerprint + same Account_Scope_ID + same source in the same Demo_Session → return the existing Import_Result. No new movements.
- **Identical-looking legitimate movements:** different rows (in one file or across files) with the same date, amount, currency and reference are distinct financial transactions. Keep every one, give each its own Movement_ID, and flag them (`DUPLICATE_ROW` warning on import, Potential_Duplicate anomaly in the engine) for human review. Any Match involving them is Pending_Review, never Auto_Reconciled.
- **Never silently drop a valid financial transaction.** Every input row ends up either as an accepted movement or as a Row_Error; accepted + rejected = total rows.

## 5. Candidate caps (owner adjustment, binding)

- When a movement's candidate list under a rule exceeds Max_Candidates_Per_Movement and is truncated, the movement is saturated. Record the total candidate count and the first N candidates ordered by Movement_ID in the Ambiguous_Match Evidence.
- Automatic reconciliation is forbidden for a saturated movement and for every candidate it had, recorded or not. Review is mandatory. Truncation must never hide a match decision.

## 6. Zero amounts (owner adjustment, binding)

- Zero-amount handling is an explicit, configurable import policy:
  - `reject` (default): the row becomes a Row_Error `AMOUNT_ZERO` and stays traceable in the Import_Result.
  - `accept-for-review`: the row is kept as a traceable movement, flagged for review, excluded from automatic reconciliation and never Auto_Reconciled.
- Under either policy the row is visible (row error or flagged movement) and counted in totals. Never discard it silently.

## 7. Safe auto-reconciliation

A Match is Auto_Reconciled only when bank and ledger movements have equal Currency_Code, equal Signed_Amount, equal Direction, equal Account_Scope_ID, both are in the Run_Scope, the rule's date condition holds, each is the other's only candidate, and neither belongs to an Ambiguous_Match, Potential_Duplicate, Reference_Collision or saturated candidate list. An equal reference alone never auto-reconciles. R4_AMOUNT_DIFFERENCE is always Pending_Review. Each movement belongs to at most one Auto_Reconciled or Manually_Reconciled Match.

## 8. State integrity

- Only the transitions in Requirement 8.2 are allowed; anything else returns `INVALID_TRANSITION` with no state change.
- Every state change checks the Idempotency_Key first, then the expected Run_Version, then applies all records atomically or none, and increments Run_Version by 1.
- Reversal keeps the Match, its Evidence and earlier decisions; nothing is deleted.

## 9. Memory and adversarial input (owner adjustment, binding)

- Measure real consumption: the Benchmark_Runner reports peak heap per scenario next to wall time.
- Enforce effective global limits: Max_Active_Sessions (100), Max_Stored_Movements (500,000) and a configurable stored-bytes limit, plus per-session limits (20 imports, 20 runs) and file limits (2 MB, 5,000 rows, 40-char amount text). Exceeding a limit returns a defined error code and leaves existing data unchanged.
- Guard against adversarial inputs: no unbounded loops or allocations driven by input; candidate enumeration through indexes, not all bank × ledger pairs; ambiguity groups bounded by the candidate cap; parsers return error codes instead of throwing.

## 10. AI explains, never decides

No use case changes a Match_Status, amount or movement from Explanation content. Every AI response is validated (schema, citations, Review_Actions, evidence, amounts) and falls back to the deterministic Explanation with a Fallback_Reason_Code. Imported text goes to the model truncated to 200 characters and wrapped in untrusted-data delimiters. Real AI stays disabled until the owner authorizes provider, model, key and budget.

## 11. Workspace, data and secrets

- Work only inside the FiscalBridgeAI workspace. Never read parent directories, other projects or any private product, and never reference private products in code or docs.
- Synthetic data only: fictitious names; account numbers and tax identifiers prefixed `DEMO-`.
- No secrets, API keys, cookie values, raw file content or LLM prompts in code, logs, audit records or `.kiro`. Secrets come only from the environment variables listed in `.env.example`.

## 12. Evidence-based verification

- Every fast-check counterexample becomes a named regression unit test, recorded RED before the fix and GREEN after.
- Never report a gate, test or benchmark as PASS without output captured from an actual execution. Benchmark docs contain only measured values.
