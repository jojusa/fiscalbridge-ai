import { ok, type Movement, type MovementSource, type Result } from "@fiscalbridge/financial-contracts";
import { calendarDayNumber, type CalendarDayErrorCode } from "./dates.js";

/*
 * Candidate indexes of the Reconciliation_Engine (design §3.3 "Indexing",
 * Requirements 6.1, 6.20, 22.5).
 *
 * Every candidate lookup goes through a hash index plus a date-sorted bucket,
 * so the engine never compares every bank × ledger pair. Determinism rules:
 *  - every bucket lists its movements sorted by Movement_ID (`byId`) and by
 *    (calendar day, Movement_ID) (`byDay`), independently of input order;
 *  - every index Map iterates its keys in ascending code-unit order;
 *  - keys are JSON-encoded string tuples, so no two distinct tuples collide
 *    (a reference containing a separator cannot alias another key);
 *  - amounts enter keys as base-10 bigint strings, never as `number`.
 * Precondition: Movement_IDs are unique across both sides (the engine checks
 * this first with `checkUniqueMovementIds`).
 */

/** A movement with its source side and its calendar day number (days since 1970-01-01). */
export interface IndexedMovement {
  readonly movement: Movement;
  readonly side: MovementSource;
  readonly day: number;
}

/** Movements sharing one index key. */
export interface MovementBucket {
  /** Sorted by Movement_ID. */
  readonly byId: readonly IndexedMovement[];
  /** Sorted by calendar day, then Movement_ID; drives the ±Date_Tolerance_Days window scans. */
  readonly byDay: readonly IndexedMovement[];
}

/** Opaque composite index key. */
export type IndexKey = string;

/** Index Map whose iteration order is ascending key order. */
export type BucketIndex = ReadonlyMap<IndexKey, MovementBucket>;

/** All indexes of one side (bank or ledger) of the Run_Scope. */
export interface SideIndex {
  readonly side: MovementSource;
  /** Every movement of the side, sorted by Movement_ID. */
  readonly movements: readonly IndexedMovement[];
  /** (currency, Account_Scope_ID): date-window scans over the pair scope of Requirement 6.1. */
  readonly byScope: BucketIndex;
  /** (currency, Account_Scope_ID, Signed_Amount): R3 equal amount. */
  readonly byAmount: BucketIndex;
  /** (currency, Account_Scope_ID, Signed_Amount, Normalized_Reference ≠ ""): R1 and R2. */
  readonly byAmountRef: BucketIndex;
  /** (currency, Account_Scope_ID, Normalized_Reference ≠ ""). */
  readonly byRef: BucketIndex;
  /** (currency, Account_Scope_ID, Direction, Normalized_Reference ≠ ""): R4. */
  readonly byDirectionRef: BucketIndex;
  /**
   * (Normalized_Reference ≠ "") with no currency or scope: Reference_Collision
   * within one source (Requirement 6.18) and, looked up on the opposite side,
   * Currency_Mismatch candidates (Requirement 6.6).
   */
  readonly byUnscopedRef: BucketIndex;
  /**
   * Potential_Duplicate signature of Requirement 6.7: (date, Signed_Amount,
   * Currency_Code, Normalized_Reference, or description when the reference is empty).
   */
  readonly byDuplicateSignature: BucketIndex;
}

/** Indexes of both sides of one Reconciliation_Run. */
export interface CandidateIndexes {
  readonly bank: SideIndex;
  readonly ledger: SideIndex;
}

/** Candidates found by a window query. */
export interface WindowResult {
  /** Number of movements in the window (all of them, not only the returned ones). */
  readonly total: number;
  /** The first `limit` movements of the window, sorted by Movement_ID. */
  readonly candidates: readonly IndexedMovement[];
}

// ---------------------------------------------------------------- keys

type KeyFields = Pick<Movement, "accountScopeId" | "date" | "signedAmount" | "direction" | "normalizedReference" | "description">;

function compositeKey(parts: readonly string[]): IndexKey {
  return JSON.stringify(parts);
}

function amountParts(m: KeyFields): string[] {
  // Signed_Amount equality is Money equality: currency, Scale and Minor_Units.
  return [m.signedAmount.currency, String(m.signedAmount.scale), m.signedAmount.minorUnits.toString()];
}

/** (currency, Account_Scope_ID). */
export function scopeKey(m: KeyFields): IndexKey {
  return compositeKey([m.signedAmount.currency, m.accountScopeId]);
}

/** (currency, Account_Scope_ID, Signed_Amount). */
export function amountKey(m: KeyFields): IndexKey {
  return compositeKey([m.signedAmount.currency, m.accountScopeId, ...amountParts(m)]);
}

/** (currency, Account_Scope_ID, Signed_Amount, Normalized_Reference); `undefined` for an empty reference. */
export function amountRefKey(m: KeyFields): IndexKey | undefined {
  if (m.normalizedReference === "") return undefined;
  return compositeKey([m.signedAmount.currency, m.accountScopeId, ...amountParts(m), m.normalizedReference]);
}

/** (currency, Account_Scope_ID, Normalized_Reference); `undefined` for an empty reference. */
export function refKey(m: KeyFields): IndexKey | undefined {
  if (m.normalizedReference === "") return undefined;
  return compositeKey([m.signedAmount.currency, m.accountScopeId, m.normalizedReference]);
}

/** (currency, Account_Scope_ID, Direction, Normalized_Reference); `undefined` for an empty reference. */
export function directionRefKey(m: KeyFields): IndexKey | undefined {
  if (m.normalizedReference === "") return undefined;
  return compositeKey([m.signedAmount.currency, m.accountScopeId, m.direction, m.normalizedReference]);
}

/** (Normalized_Reference) alone; `undefined` for an empty reference. */
export function unscopedRefKey(m: KeyFields): IndexKey | undefined {
  if (m.normalizedReference === "") return undefined;
  return compositeKey([m.normalizedReference]);
}

/**
 * Potential_Duplicate signature (Requirement 6.7): date, Signed_Amount and
 * Currency_Code plus the Normalized_Reference, or the description when the
 * reference is empty. The tag keeps a reference and an equal description apart.
 * Account_Scope_ID is not part of the signature, as in Requirement 6.7.
 */
export function duplicateSignatureKey(m: KeyFields): IndexKey {
  const discriminator =
    m.normalizedReference === "" ? ["description", m.description] : ["reference", m.normalizedReference];
  return compositeKey([m.date, ...amountParts(m), ...discriminator]);
}

// ---------------------------------------------------------------- build

function compareIds(a: IndexedMovement, b: IndexedMovement): number {
  const x = a.movement.movementId;
  const y = b.movement.movementId;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Code-unit order: locale-independent, so key iteration is identical on every host. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDayThenId(a: IndexedMovement, b: IndexedMovement): number {
  return a.day !== b.day ? a.day - b.day : compareIds(a, b);
}

function freezeIndex(groups: Map<IndexKey, IndexedMovement[]>): BucketIndex {
  const result = new Map<IndexKey, MovementBucket>();
  for (const key of [...groups.keys()].sort(compareKeys)) {
    const byId = groups.get(key) ?? [];
    // Members were appended in Movement_ID order; `byDay` re-sorts a copy with an id tiebreak.
    const byDay = [...byId].sort(compareDayThenId);
    result.set(key, Object.freeze({ byId: Object.freeze(byId), byDay: Object.freeze(byDay) }));
  }
  return result;
}

function add(groups: Map<IndexKey, IndexedMovement[]>, key: IndexKey | undefined, entry: IndexedMovement): void {
  if (key === undefined) return;
  const list = groups.get(key);
  if (list === undefined) groups.set(key, [entry]);
  else list.push(entry);
}

/**
 * Builds every index of one side. Linear in the number of movements plus the
 * sorting cost. `DATE_INVALID` when a movement date is not a real calendar day,
 * which cannot happen for contract-validated movements.
 */
export function buildSideIndex(
  side: MovementSource,
  movements: readonly Movement[],
): Result<SideIndex, CalendarDayErrorCode> {
  const entries: IndexedMovement[] = [];
  for (const movement of movements) {
    const day = calendarDayNumber(movement.date);
    if (!day.ok) return day;
    entries.push(Object.freeze({ movement, side, day: day.value }));
  }
  entries.sort(compareIds);

  const byScope = new Map<IndexKey, IndexedMovement[]>();
  const byAmount = new Map<IndexKey, IndexedMovement[]>();
  const byAmountRef = new Map<IndexKey, IndexedMovement[]>();
  const byRef = new Map<IndexKey, IndexedMovement[]>();
  const byDirectionRef = new Map<IndexKey, IndexedMovement[]>();
  const byUnscopedRef = new Map<IndexKey, IndexedMovement[]>();
  const byDuplicateSignature = new Map<IndexKey, IndexedMovement[]>();
  for (const entry of entries) {
    const m = entry.movement;
    add(byScope, scopeKey(m), entry);
    add(byAmount, amountKey(m), entry);
    add(byAmountRef, amountRefKey(m), entry);
    add(byRef, refKey(m), entry);
    add(byDirectionRef, directionRefKey(m), entry);
    add(byUnscopedRef, unscopedRefKey(m), entry);
    add(byDuplicateSignature, duplicateSignatureKey(m), entry);
  }

  return ok(
    Object.freeze({
      side,
      movements: Object.freeze(entries),
      byScope: freezeIndex(byScope),
      byAmount: freezeIndex(byAmount),
      byAmountRef: freezeIndex(byAmountRef),
      byRef: freezeIndex(byRef),
      byDirectionRef: freezeIndex(byDirectionRef),
      byUnscopedRef: freezeIndex(byUnscopedRef),
      byDuplicateSignature: freezeIndex(byDuplicateSignature),
    }),
  );
}

/** Builds the bank and ledger indexes of one Reconciliation_Run. */
export function buildCandidateIndexes(
  bank: readonly Movement[],
  ledger: readonly Movement[],
): Result<CandidateIndexes, CalendarDayErrorCode> {
  const bankIndex = buildSideIndex("bank", bank);
  if (!bankIndex.ok) return bankIndex;
  const ledgerIndex = buildSideIndex("ledger", ledger);
  if (!ledgerIndex.ok) return ledgerIndex;
  return ok(Object.freeze({ bank: bankIndex.value, ledger: ledgerIndex.value }));
}

// ---------------------------------------------------------------- queries

const NO_MOVEMENTS: readonly IndexedMovement[] = Object.freeze([]);
const EMPTY_WINDOW: WindowResult = Object.freeze({ total: 0, candidates: NO_MOVEMENTS });

/** Members of the bucket under `key`, sorted by Movement_ID; empty when absent. */
export function membersOf(index: BucketIndex, key: IndexKey | undefined): readonly IndexedMovement[] {
  if (key === undefined) return NO_MOVEMENTS;
  return index.get(key)?.byId ?? NO_MOVEMENTS;
}

/** Buckets with at least two members, in ascending key order (duplicate and collision groups). */
export function multiMemberBuckets(index: BucketIndex): readonly MovementBucket[] {
  const groups: MovementBucket[] = [];
  for (const bucket of index.values()) if (bucket.byId.length >= 2) groups.push(bucket);
  return groups;
}

/** First position in `byDay` whose day is ≥ `day` (binary search). */
function lowerBound(byDay: readonly IndexedMovement[], day: number): number {
  let lo = 0;
  let hi = byDay.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((byDay[mid]?.day ?? Number.POSITIVE_INFINITY) < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Movements of `bucket` whose calendar day is within ±`toleranceDays` of
 * `centerDay` (inclusive on both ends). Binary search on the day-sorted list, so
 * counting costs O(log n). Returns the total window size and the first `limit`
 * movements by Movement_ID (all of them when `limit` is omitted).
 */
export function queryWindow(
  bucket: MovementBucket | undefined,
  centerDay: number,
  toleranceDays: number,
  limit?: number,
): WindowResult {
  if (bucket === undefined || toleranceDays < 0) return EMPTY_WINDOW;
  const from = lowerBound(bucket.byDay, centerDay - toleranceDays);
  const to = lowerBound(bucket.byDay, centerDay + toleranceDays + 1);
  const total = to - from;
  if (total <= 0) return EMPTY_WINDOW;
  const take = limit === undefined ? total : Math.max(0, Math.min(limit, total));

  let candidates: IndexedMovement[];
  if (total === bucket.byId.length) {
    // The window covers the whole bucket: the id-sorted list is the answer.
    candidates = bucket.byId.slice(0, take);
  } else if (take === total) {
    candidates = bucket.byDay.slice(from, to).sort(compareIds);
  } else {
    // Truncated window: walk the id-sorted list and keep in-window members until `take`.
    const low = centerDay - toleranceDays;
    const high = centerDay + toleranceDays;
    candidates = [];
    for (const entry of bucket.byId) {
      if (candidates.length >= take) break;
      if (entry.day >= low && entry.day <= high) candidates.push(entry);
    }
  }
  return Object.freeze({ total, candidates: Object.freeze(candidates) });
}

/**
 * Members of `bucket` within ±`toleranceDays` of `centerDay`, in (day,
 * Movement_ID) order, located by binary search. For rules that must check
 * extra conditions on every window member (R4 amount difference); the cost is
 * the window size, never the whole opposite side.
 */
export function windowByDay(
  bucket: MovementBucket | undefined,
  centerDay: number,
  toleranceDays: number,
): readonly IndexedMovement[] {
  if (bucket === undefined || toleranceDays < 0) return NO_MOVEMENTS;
  const from = lowerBound(bucket.byDay, centerDay - toleranceDays);
  const to = lowerBound(bucket.byDay, centerDay + toleranceDays + 1);
  return to > from ? bucket.byDay.slice(from, to) : NO_MOVEMENTS;
}

/** Opposite-side movements in the same (currency, Account_Scope_ID) within ±`toleranceDays`. */
export function sameScopeWithinDays(
  other: SideIndex,
  probe: IndexedMovement,
  toleranceDays: number,
  limit?: number,
): WindowResult {
  return queryWindow(other.byScope.get(scopeKey(probe.movement)), probe.day, toleranceDays, limit);
}

/** Opposite-side movements with equal Signed_Amount (same currency and scope) within ±`toleranceDays` (R3). */
export function sameAmountWithinDays(
  other: SideIndex,
  probe: IndexedMovement,
  toleranceDays: number,
  limit?: number,
): WindowResult {
  return queryWindow(other.byAmount.get(amountKey(probe.movement)), probe.day, toleranceDays, limit);
}

/**
 * Opposite-side movements with equal Signed_Amount and equal non-empty
 * Normalized_Reference within ±`toleranceDays` (R2; R1 with tolerance 0).
 */
export function sameAmountRefWithinDays(
  other: SideIndex,
  probe: IndexedMovement,
  toleranceDays: number,
  limit?: number,
): WindowResult {
  const key = amountRefKey(probe.movement);
  return key === undefined ? EMPTY_WINDOW : queryWindow(other.byAmountRef.get(key), probe.day, toleranceDays, limit);
}

/**
 * Opposite-side movements with equal Direction and equal non-empty
 * Normalized_Reference (same currency and scope) within ±`toleranceDays` (R4).
 * The amount-difference conditions are checked by the rule itself.
 */
export function sameDirectionRefWithinDays(
  other: SideIndex,
  probe: IndexedMovement,
  toleranceDays: number,
  limit?: number,
): WindowResult {
  const key = directionRefKey(probe.movement);
  return key === undefined ? EMPTY_WINDOW : queryWindow(other.byDirectionRef.get(key), probe.day, toleranceDays, limit);
}

/** Date_Difference_Days of an indexed pair: bank day minus ledger day. */
export function dayDifference(bank: IndexedMovement, ledger: IndexedMovement): number {
  return bank.day - ledger.day;
}
