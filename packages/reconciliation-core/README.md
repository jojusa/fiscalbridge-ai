# @fiscalbridge/reconciliation-core

The deterministic reconciliation engine of FiscalBridge AI. `reconcile` is a pure function from bank movements, ledger movements and a Rule_Config to a Reconciliation_Result: Matches, Anomalies with Evidence, one Movement_Status per input movement, and per-currency summary totals.

The engine decides. The AI layer (`anomaly-analysis`) only explains its output and never changes it.

This package depends only on `@fiscalbridge/financial-contracts`. It has no dependency on Next.js, React, a database, an ORM or an LLM SDK.

> Demo with synthetic data. Not production financial software.

## Contents

- [Public API](#public-api)
- [Usage](#usage)
- [Processing steps](#processing-steps)
- [Rules R1–R4](#rules-r1r4)
- [Rule precedence and eligibility](#rule-precedence-and-eligibility)
- [Ambiguity and the candidate cap](#ambiguity-and-the-candidate-cap)
- [Pre-pass anomalies](#pre-pass-anomalies)
- [Auto_Reconciled conditions](#auto_reconciled-conditions)
- [Classification of unmatched movements](#classification-of-unmatched-movements)
- [Movement_Status and summary totals](#movement_status-and-summary-totals)
- [Evidence](#evidence)
- [Deterministic IDs and ordering](#deterministic-ids-and-ordering)
- [Rule_Config defaults and validation](#rule_config-defaults-and-validation)
- [Errors](#errors)
- [Purity and exact money](#purity-and-exact-money)
- [License](#license)

## Public API

The only entry point is the package root (`"exports": { ".": "./dist/index.js" }`). Deep imports are not supported.

| Export | Kind | Purpose |
|---|---|---|
| `reconcile(bank, ledger, config, options?)` | function | The engine. Returns `Result<ReconciliationResult, EngineErrorCode>`. |
| `ENGINE_VERSION` | constant (`1`) | Engine version recorded in every result. |
| `ReconcileOptions` | type | `{ currencyTable?: CurrencyTable }`; defaults to `DEFAULT_CURRENCY_TABLE` from `financial-contracts`. |
| `EngineErrorCode` | type | `"RULE_CONFIG_INVALID" \| "DUPLICATE_MOVEMENT_ID" \| "MOVEMENT_INVALID"`. |
| `MovementInvalidErrorCode` | type | `"MOVEMENT_INVALID"`. |
| `DEFAULT_RULE_CONFIG` | constant | Deeply frozen default Rule_Config for the default Currency_Table. |
| `createDefaultRuleConfig(table?)` | function | Fresh, mutable default Rule_Config with limits converted at the given table's Scales. |
| `DEFAULT_FEE_KEYWORDS` | constant | `COMISION`, `COMMISSION`, `FEE`, `GMF`, `4X1000`, `CHARGE`. |
| `DEFAULT_CURRENCY_LIMITS` | constant | Per-currency Amount_Difference_Limit and Fee_Max_Amount defaults, as decimal strings in major units. |
| `checkRuleConfig(config, table)` | function | Validation with field paths and issue codes (for configuration screens). |
| `validateRuleConfig(config, table)` | function | Engine guard: validated copy or `RULE_CONFIG_INVALID`. |
| `RuleConfigErrorCode` | type | `"RULE_CONFIG_INVALID"`. |
| `amountDifferenceLimitOf(config, currency)` | function | Amount_Difference_Limit in Minor_Units; `0n` when not configured. |
| `amountDifferenceLimitBpsOf(config, currency)` | function | Amount_Difference_Limit_Bps, or `undefined` when unset. |
| `feeMaxAmountOf(config, currency)` | function | Fee_Max_Amount in Minor_Units; `0n` when not configured. |
| `checkUniqueMovementIds(bank, ledger)` | function | `DUPLICATE_MOVEMENT_ID` guard. |
| `DuplicateMovementIdErrorCode` | type | `"DUPLICATE_MOVEMENT_ID"`. |
| `deriveMovementStatus(movementIds, matches)` | function | Movement_Status derivation of Requirement 6.11. |
| `computeSummary(bank, ledger, movementStatus, anomalies)` | function | Per-currency summary totals. Returns `CURRENCY_MISMATCH` if one currency appears with two Scales. |
| `reconciliationRate(reconciled, total)` | function | Percentage string with one decimal, half-up, or `"N/A"`. |
| `SummaryErrorCode` | type | `"CURRENCY_MISMATCH"`. |
| `applyDecision(result, decision, movements)` | function | Pure Match_Status transition for approve, reject or reverse. Returns `Result<DecisionOutcome, TransitionErrorCode>`. |
| `TransitionDecision`, `TransitionDecisionKind` | types | `{ kind: "approve" \| "reject" \| "reverse"; matchId }`. |
| `RunMovements` | type | `{ bank, ledger }`: the movements that produced the result, needed to recompute totals. |
| `DecisionOutcome`, `MatchTransition`, `MatchTransitionCause` | types | New result plus every Match_Status change (`decision`, `supersede`, `restore`), ordered by Match ID. |
| `TransitionErrorCode` | type | `"MATCH_NOT_FOUND" \| "INVALID_TRANSITION" \| "MOVEMENT_ALREADY_RECONCILED" \| "MOVEMENTS_MISMATCH"`. |
| `PACKAGE_NAME` | constant | `"@fiscalbridge/reconciliation-core"`. |

`deriveMovementStatus` and `computeSummary` are exported so that callers can recompute statuses and totals. `applyDecision` uses them after every decision.

### Match_Status transitions

`applyDecision` allows only these transitions; any other request returns `INVALID_TRANSITION` with no change. Rejected and Reversed are terminal.

| From | To | Trigger |
|---|---|---|
| Pending_Review | Manually_Reconciled | approve |
| Pending_Review | Rejected | reject |
| Auto_Reconciled, Manually_Reconciled | Reversed | reverse |
| Pending_Review | Superseded | system: a Match sharing a movement is approved (`supersededBy` = approved Match ID) |
| Superseded | Pending_Review | system: the superseding Match is reversed and neither movement belongs to another Auto_Reconciled or Manually_Reconciled Match (`supersededBy` is cleared) |

Checks run in this order: `MOVEMENTS_MISMATCH` (the given movements are not exactly the result's movements), `MATCH_NOT_FOUND`, `INVALID_TRANSITION`, and for approve `MOVEMENT_ALREADY_RECONCILED`. After a successful decision, Movement_Status and the summary are recomputed. Matches, Evidence and Anomalies are never deleted or edited, amounts never change and no movement is created, including when a Match with a non-zero Amount_Difference is approved. Idempotency keys, Run_Version checks, reasons and Manual_Decision records belong to `reconciliation-application`.

All contract types (`BankMovement`, `LedgerMovement`, `RuleConfig`, `ReconciliationResult`, `Match`, `Anomaly`, `Evidence`, `CurrencyTable`, `Result`) come from `@fiscalbridge/financial-contracts`.

## Usage

```ts
import type { BankMovement, LedgerMovement } from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, reconcile } from "@fiscalbridge/reconciliation-core";

// 123,456,789,012,345.67 COP = 12,345,678,901,234,567 Minor_Units, above 2^53.
const amount = { minorUnits: 12_345_678_901_234_567n, currency: "COP", scale: 2 } as const;

const bank: BankMovement[] = [
  {
    movementId: "BANK-demo-0001",
    accountScopeId: "DEMO-ACC-001",
    date: "2026-03-02",
    signedAmount: amount,
    direction: "Inflow",
    originalAmountText: "123456789012345.67",
    originalReference: "INV-0042",
    normalizedReference: "INV0042",
    description: "Transfer from Acme Demo Ltd",
    originalValues: { date: "2026-03-02", amount: "123456789012345.67", reference: "INV-0042" },
    sourceRowNumber: 2,
  },
];

const ledger: LedgerMovement[] = [
  {
    movementId: "LEDGER-demo-0001",
    accountScopeId: "DEMO-ACC-001",
    date: "2026-03-02",
    signedAmount: amount,
    direction: "Inflow",
    originalAmountText: "123456789012345.67",
    originalReference: "inv 0042",
    normalizedReference: "INV0042",
    description: "Invoice INV-0042 Acme Demo Ltd",
    originalValues: { date: "2026-03-02", debit: "123456789012345.67", credit: "", reference: "inv 0042" },
    sourceRowNumber: 2,
  },
];

const result = reconcile(bank, ledger, DEFAULT_RULE_CONFIG);
if (!result.ok) {
  console.error(result.error); // "RULE_CONFIG_INVALID" | "DUPLICATE_MOVEMENT_ID" | "MOVEMENT_INVALID"
} else {
  const [match] = result.value.matches;
  // match.ruleId === "R1_EXACT", match.status === "Auto_Reconciled", match.confidenceLevel === "High"
  // match.evidence.comparedFields.referenceMatchKind === "Normalized"
  // match.evidence.amountDifference.minorUnits === 0n
  // result.value.movementStatus → both movements "Auto_Reconciled"
  // result.value.summaryByCurrency.COP.reconciliationRate === "100.0"
}
```

In the application, movements come from `reconciliation-importers`, which produces contract-validated movements with content-derived Movement_IDs.

## Processing steps

`reconcile` runs these steps in order. A failing step returns its error code and no result.

1. Validate the Rule_Config against the Currency_Table → `RULE_CONFIG_INVALID`.
2. Check that every Movement_ID is unique across both sides → `DUPLICATE_MOVEMENT_ID`.
3. Check each movement (currency in the Currency_Table with the table's Scale, Direction agreeing with the sign of a non-zero Signed_Amount, real calendar date) and build the candidate indexes → `MOVEMENT_INVALID`.
4. Pre-pass anomalies: Potential_Duplicate, Reference_Collision, Currency_Mismatch.
5. Rules R1 → R4: Matches, Ambiguous_Match and Amount_Difference anomalies.
6. Classification of movements without any Match: Possible_Bank_Fee, Unmatched_Bank_Movement, Unmatched_Ledger_Movement.
7. Movement_Status per input movement and per-currency summary.

The result carries `contractVersion`, `engineVersion` (`ENGINE_VERSION`) and `ruleConfigVersion` (the Rule_Config `version`).

The engine does not run the full contract schema on movements. Callers pass movements that passed `financial-contracts` validation (the Importer does this).

## Rules R1–R4

Every rule considers only bank–ledger pairs with equal Currency_Code (and Scale) and equal Account_Scope_ID. Candidates are found through hash indexes keyed by currency, Account_Scope_ID, Signed_Amount, Normalized_Reference and Direction, plus day-sorted buckets for the date window. The engine never compares every bank × ledger pair.

| Rule ID | Conditions | Confidence_Level | Status of a reciprocal-unique pair |
|---|---|---|---|
| `R1_EXACT` | equal Signed_Amount, equal date, equal non-empty Normalized_Reference | High | Auto_Reconciled |
| `R2_REFERENCE` | equal Signed_Amount, equal non-empty Normalized_Reference, \|Date_Difference_Days\| ≤ Date_Tolerance_Days | Medium | Auto_Reconciled |
| `R3_AMOUNT_DATE` | equal Signed_Amount, \|Date_Difference_Days\| ≤ Date_Tolerance_Days | Low | Pending_Review; Auto_Reconciled only when `r3AutoAccept` is `true` (default `false`) |
| `R4_AMOUNT_DIFFERENCE` | equal Direction, equal non-empty Normalized_Reference, 0 < \|Amount_Difference\| ≤ Amount_Difference_Limit of the currency, bps limit when configured, \|Date_Difference_Days\| ≤ Date_Tolerance_Days | Low | Pending_Review, always |

The Auto_Reconciled status in this table is the rule's starting point. Every Auto_Reconciled candidate is then checked against the [Auto_Reconciled conditions](#auto_reconciled-conditions) and downgraded to Pending_Review when any condition fails.

Details:

- **Date_Tolerance_Days** is an integer 0–31, default 3. R1 always uses 0. The window is inclusive on both ends and measured in calendar days (bank date minus ledger date).
- **R4 limits.** Amount_Difference_Limit is per currency, in Minor_Units. A currency without a configured value uses 0, so R4 proposes nothing for that currency. When `amountDifferenceLimitBps` is set for the currency, the pair must also satisfy `|diff| × 10,000 ≤ bps × max(|bank|, |ledger|)`, computed with bigint arithmetic.
- **R4 anomaly.** Every R4 Match, including Pending_Review Matches created from an R4 ambiguity, gets an Amount_Difference Anomaly sharing the Match Evidence.
- Only rules listed in `enabledRules` run, always in the order R1 → R4.
- Approving a Match with a non-zero Amount_Difference is an application concern. The engine never changes an amount and never creates an adjusting movement.

## Rule precedence and eligibility

Rules run in priority order R1 → R4. For each rule:

1. **Eligibility.** A movement that belongs to any Match from a higher-priority rule is removed from the rule's indexes and is not probed. Every movement covered by an Ambiguous_Match Anomaly also belongs to a Pending_Review Match, so ambiguous movements are excluded from every lower-priority rule.
2. **Candidates.** Every eligible movement of both sides is probed against the eligible movements of the other side. Each movement therefore gets its own candidate count.
3. **Ambiguity.** A movement with two or more candidates produces an Ambiguous_Match Anomaly (see below).
4. **Reciprocal-unique pairs.** A bank movement and a ledger movement that are each other's only candidate produce one Match with the rule's Confidence_Level and status, subject to the Auto_Reconciled guard.

All decisions of one rule use the eligibility at the start of that rule, so probe order does not affect the result.

## Ambiguity and the candidate cap

When a movement has two or more candidates under a rule, the engine:

- creates one Ambiguous_Match Anomaly covering the movement and its recorded candidates;
- creates one Pending_Review Match for each distinct recorded pair (a pair recorded by several anomalies yields one Match, deduplicated by Match ID);
- excludes those movements from every lower-priority rule.

**Candidate cap.** `maxCandidatesPerMovement` is an integer 2–100, default 20. The Ambiguous_Match Evidence records:

- `candidateMovementIds`: the first `maxCandidatesPerMovement` candidates ordered by Movement_ID;
- `candidateTotal`: the total candidate count before truncation;
- `comparedFields.saturated`: `true` when the list was truncated.

Pending_Review Matches are created only for the recorded candidates.

**Saturation.** A movement whose candidate list exceeds the cap is saturated. No Match involving the saturated movement is ever Auto_Reconciled. For R1–R3, no Match involving any of its candidates, recorded or not, is ever Auto_Reconciled either. Unrecorded candidates are not listed and stay eligible for lower-priority rules, but every Match they later join is Pending_Review. R4 needs no candidate marking because all R4 Matches are Pending_Review. Truncation never hides a decision: review is mandatory for every movement involved.

## Pre-pass anomalies

The pre-pass runs before the rules. Its anomalies use Evidence rule ID `PREPASS` (version 1) and Confidence_Level Low, because they propose no Match.

| Anomaly_Type | Condition | Effect |
|---|---|---|
| Potential_Duplicate | Two or more movements of the same source share date, Signed_Amount (currency, Scale, Minor_Units) and Normalized_Reference, or description when the reference is empty. Account_Scope_ID is not part of the signature (Requirement 6.7). | No Match involving these movements is Auto_Reconciled. |
| Reference_Collision | Two or more movements of the same source share a non-empty Normalized_Reference and are not all members of one Potential_Duplicate group. The group is keyed by Normalized_Reference only, across currencies and Account_Scope_IDs. | No Match involving these movements is Auto_Reconciled. |
| Currency_Mismatch | A bank movement and a ledger movement share a non-empty Normalized_Reference and have different Currency_Codes. Keyed by Normalized_Reference only. | No Match for the pair (rules only pair equal currencies). |

Identical-looking movements are kept: each has its own Movement_ID and is flagged for review, never dropped.

**Group chunking.** A group larger than `maxCandidatesPerMovement` is split into consecutive chunks ordered by Movement_ID, of nearly equal size and never larger than the cap. Each chunk is its own Anomaly, and its Evidence records `groupSize`, `chunkIndex` and `chunkCount`. Nothing is truncated: every flagged movement appears in at least one Anomaly. For Currency_Mismatch, each side is chunked to at most half the cap and the chunks are paired cyclically, so the number of anomalies stays linear in the input.

## Auto_Reconciled conditions

A Match is Auto_Reconciled only when all of the following hold. Otherwise it is Pending_Review.

1. The rule may auto-reconcile: R1 or R2, or R3 with `r3AutoAccept: true`. R4 never auto-reconciles.
2. Bank and ledger movements have equal Currency_Code and Scale.
3. They have equal Signed_Amount, so Amount_Difference is zero, and the amount is non-zero.
4. They have equal Direction.
5. They have equal Account_Scope_ID.
6. Both are in the Run_Scope (the engine input).
7. The rule's date condition holds; for R1 and R2, the rule's non-empty reference equality holds.
8. Each is the other's only candidate under the rule.
9. Neither carries the `AMOUNT_ZERO` review flag or has zero Minor_Units.
10. Neither belongs to a Potential_Duplicate, Reference_Collision or Ambiguous_Match Anomaly, to a saturated candidate list, or to the candidates of a saturated movement.

An equal reference, exact or normalized, never produces Auto_Reconciled by itself. Each movement ends up in at most one Auto_Reconciled Match.

**Zero amounts.** Zero-amount movements exist only under the importer's `accept-for-review` policy and carry the `AMOUNT_ZERO` review flag. They take part in candidate search, so they still surface ambiguity and review proposals, but no Match involving them is Auto_Reconciled.

## Classification of unmatched movements

After all rules, every movement that belongs to no Match (of any status) is classified. Evidence uses rule ID `CLASSIFY` (version 1) and Confidence_Level Low.

- **Possible_Bank_Fee**: a bank movement with a negative Signed_Amount, absolute value ≤ the Fee_Max_Amount of its currency, and a normalized description that contains a Fee_Keyword. A currency without a configured Fee_Max_Amount uses 0, so it has no Possible_Bank_Fee. The description is normalized like a reference (NFKD, combining marks removed, uppercase, only A–Z and 0–9 kept) and a keyword matches as a substring: `Comisión bancaria` contains `COMISION`, `GMF 4 x 1000` contains `4X1000`. The first matching keyword in Rule_Config order is recorded.
- **Unmatched_Bank_Movement** / **Unmatched_Ledger_Movement**: every other movement without a Match, by source.

A movement with only a Pending_Review Match is not classified here; it is reviewed through that Match.

## Movement_Status and summary totals

`deriveMovementStatus` assigns exactly one status per input Movement_ID:

1. Auto_Reconciled or Manually_Reconciled when the movement belongs to a Match with that status;
2. otherwise Pending_Review when it belongs to a Pending_Review Match;
3. otherwise Unmatched.

Rejected, Superseded and Reversed Matches do not contribute.

`computeSummary` produces one entry per currency (keys in ascending order). Amounts are absolute values summed as bigint Minor_Units and never cross currencies:

- `bankCount`, `bankTotal`, `ledgerCount`, `ledgerTotal`;
- `reconciledAmount`: bank movements with Auto_Reconciled or Manually_Reconciled;
- `pendingAmount`: bank movements with Pending_Review or Unmatched;
- `reconciliationRate`: reconciled bank count divided by bank count, as a percentage string rounded half-up to one decimal with integer arithmetic (`"66.7"`, `"12.5"`, `"100.0"`), or `"N/A"` when the currency has no bank movement;
- `bankByStatus`, `ledgerByStatus`: count and total per Movement_Status; the four totals of a side sum to the side total;
- `anomalyCounts`: per Anomaly_Type, the anomalies involving at least one movement of the currency. A Currency_Mismatch Anomaly counts once in each currency it involves.

## Evidence

Every Match and Anomaly carries Evidence with the rule ID and version, the involved Movement_IDs (sorted) and the Confidence_Level.

- **Pair Evidence** (Matches and Amount_Difference anomalies): date, Signed_Amount (Minor_Units, currency, Scale as strings), Direction, Account_Scope_ID, Original_Reference and Normalized_Reference of both movements; Reference_Match_Kind for rules that compare references (R1, R2, R4); `dateDifferenceDays` (bank minus ledger); `amountDifference` (bank minus ledger) only when both movements share Currency_Code and Scale.
- **Ambiguous_Match Evidence**: the probe movement's fields, `candidateMovementIds`, `candidateTotal`, `saturated`, and per candidate its Original_Reference and, for reference rules, Reference_Match_Kind.
- **Reference_Match_Kind**: `Exact` when the Original_References are identical after trimming, `Normalized` when only the Normalized_References are equal.

Amounts in compared fields are base-10 strings, never JSON numbers.

## Deterministic IDs and ordering

- Match ID: `MCH-` + SHA-256 of a domain tag, the rule ID and the sorted, de-duplicated Movement_IDs.
- Anomaly ID: `ANM-` + SHA-256 of a domain tag, the Anomaly_Type and the sorted, de-duplicated Movement_IDs.
- Hashing uses `hashParts` from `financial-contracts` (`sha256` from `@noble/hashes`).
- Index keys iterate in ascending code-unit order; bucket members are ordered by Movement_ID or by (day, Movement_ID); candidate lists are ordered by Movement_ID.
- `matches` and `anomalies` are sorted by ID; `movementStatus` keys are in ascending Movement_ID order.

Running the engine twice on the same input returns deep-equal results, and permuting the input order does not change the result.

## Rule_Config defaults and validation

`DEFAULT_RULE_CONFIG` (and `createDefaultRuleConfig()`):

| Field | Default |
|---|---|
| `enabledRules` | `R1_EXACT`, `R2_REFERENCE`, `R3_AMOUNT_DATE`, `R4_AMOUNT_DIFFERENCE` |
| `dateToleranceDays` | 3 |
| `r3AutoAccept` | `false` |
| `maxCandidatesPerMovement` | 20 |
| `amountDifferenceLimitBps` | unset |
| `feeKeywords` | `COMISION`, `COMMISSION`, `FEE`, `GMF`, `4X1000`, `CHARGE` |
| `groupMatching` | `false` (P1; not implemented, the engine ignores it) |

Per-currency defaults (configurable demo values, converted to Minor_Units at the Currency_Table Scale):

| Currency | Amount_Difference_Limit | Fee_Max_Amount |
|---|---|---|
| COP | 5,000.00 (500000) | 50,000.00 (5000000) |
| USD | 5.00 (500) | 50.00 (5000) |
| EUR | 5.00 (500) | 50.00 (5000) |
| JPY | 500 (500) | 5,000 (5000) |
| KWD | 1.500 (1500) | 15.000 (15000) |

A currency without a configured value uses 0, which disables R4 proposals and Possible_Bank_Fee classification for that currency. `createDefaultRuleConfig(table)` omits a default that cannot be expressed at the table's Scale.

Validation (`checkRuleConfig`, used by `validateRuleConfig`) rejects: Date_Tolerance_Days outside 0–31, negative limits, Amount_Difference_Limit_Bps outside 0–10,000, Max_Candidates_Per_Movement outside 2–100, a repeated rule in `enabledRules`, Fee_Keywords not in normalized form (`^[A-Z0-9]{1,40}$`), and any per-currency key absent from the Currency_Table (`CURRENCY_UNSUPPORTED`). The engine maps any issue to `RULE_CONFIG_INVALID`.

## Errors

Errors are values: `reconcile` returns `{ ok: false, error }` and never throws for expected conditions.

| Code | Cause |
|---|---|
| `RULE_CONFIG_INVALID` | The Rule_Config fails validation against the schema or the Currency_Table. |
| `DUPLICATE_MOVEMENT_ID` | A Movement_ID appears more than once, within one side or across sides. |
| `MOVEMENT_INVALID` | A movement's currency is not in the Currency_Table, its Scale differs from the table's Scale, its Direction disagrees with the sign of a non-zero Signed_Amount, or its date is not a real `YYYY-MM-DD` day. Contract-validated movements from the Importer do not trigger it. |

The Application_Layer, not the engine, returns `ACCOUNT_SCOPE_MISMATCH` when the bank and ledger imports of a run have different Account_Scope_IDs.

## Purity and exact money

- `reconcile` is a pure function of its arguments. The source references no `fetch`, no `node:` module, no `process.env`, no `Date.now`, no zero-argument `new Date()` and no `Math.random`. It performs no I/O and reads no clock, random source or environment. Calendar-day arithmetic uses integer "days from civil" computation without `Date`.
- These rules are enforced by `npm run dep:check` (dependency-cruiser and an AST scan).
- Money is `{ minorUnits: bigint; currency; scale }`. Amounts are compared, subtracted and summed as bigint only, never converted to a JavaScript `number`, and only within one Currency_Code and Scale. No exchange rates are used. Amounts above 2^53 Minor_Units are preserved exactly.
- Input movements are not mutated; Original_Amount_Text, Original_Reference and Original_Values are never altered.

## License

Apache License 2.0. See the repository `LICENSE` file.
