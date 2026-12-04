import type {
  Anomaly,
  AnomalyType,
  ConfidenceLevel,
  Evidence,
  Movement,
  ReferenceMatchKind,
} from "@fiscalbridge/financial-contracts";
import { anomalyId, sortedUniqueIds } from "./ids.js";
import {
  dayDifference,
  duplicateSignatureKey,
  multiMemberBuckets,
  type CandidateIndexes,
  type IndexedMovement,
  type SideIndex,
} from "./indexes.js";

/*
 * Pre-pass anomaly detection (design §3.3 "Pre-pass anomalies that gate
 * Auto_Reconciled"; Requirements 6.6, 6.7, 6.10, 6.18, 6.20).
 *
 * Runs before rules R1–R4 over the candidate indexes and produces:
 *  - Potential_Duplicate (Req 6.7): movements of one source sharing date,
 *    Signed_Amount, Currency_Code and Normalized_Reference (description when the
 *    reference is empty). Account_Scope_ID is not part of the signature,
 *    following the requirement text.
 *  - Reference_Collision (Req 6.18): movements of one source sharing a non-empty
 *    Normalized_Reference that are not all members of one Potential_Duplicate
 *    group. The requirement names no currency or Account_Scope_ID condition, so
 *    the group is keyed by the Normalized_Reference alone. The design (§3.3
 *    "Indexing") keys it by source|currency|accountScope|reference; where the
 *    two disagree the requirement wins. The wider key flags more movements for
 *    review and never fewer, which is the safe direction.
 *  - Currency_Mismatch (Req 6.6): a bank and a ledger movement with equal
 *    non-empty Normalized_Reference and different Currency_Code. Also keyed by
 *    the reference alone, as in the requirement. Rules only pair movements of
 *    equal currency and Account_Scope_ID (Req 6.1), so such a pair can never
 *    become a Match; `isCurrencyMismatchPair` states the condition explicitly
 *    for the rules.
 *
 * Group size bound (financial invariant 9). A group larger than
 * Max_Candidates_Per_Movement is split into consecutive chunks ordered by
 * Movement_ID, each its own Anomaly, of nearly equal size and never larger than
 * the cap. Evidence records the full group size and the chunk position. Unlike
 * the Ambiguous_Match cap (Req 6.19), nothing is truncated: Potential_Duplicate
 * and Reference_Collision force Pending_Review, so every flagged movement must
 * appear in an Anomaly that explains why (financial invariant 4). Each movement
 * belongs to one duplicate signature and one reference per side, so the total
 * output is linear in the input. For Currency_Mismatch both sides are chunked
 * to at most half the cap each and the chunks are paired cyclically: every
 * involved movement appears in at least one Anomaly, each Anomaly holds at
 * least one bank and one ledger movement, and the Anomaly count stays linear
 * (never bank chunks × ledger chunks).
 *
 * Evidence (Req 6.10). Pre-pass anomalies come from no matching rule, so their
 * Evidence uses the fixed rule ID `PREPASS` (version 1). They propose no Match,
 * so they carry Confidence_Level Low. Compared fields hold the shared signature
 * values, the Original_Reference of every listed member (`members.<i>.*`, or
 * `bank.<i>.*` / `ledger.<i>.*`, in Movement_ID order) and the
 * Reference_Match_Kind: Exact when all listed Original_References are equal
 * after trimming, otherwise Normalized. A Currency_Mismatch chunk with exactly
 * one bank and one ledger movement also records Date_Difference_Days. No
 * Amount_Difference is recorded: Currency_Mismatch involves different
 * currencies, and the one-sided anomalies are not pairs.
 *
 * Determinism (Req 6.20): indexes iterate keys in sorted order and list members
 * by Movement_ID; Anomaly IDs derive from the type and the sorted Movement_IDs;
 * the output is sorted by Anomaly ID.
 */

/** Rule ID recorded in the Evidence of every pre-pass Anomaly. */
export const PREPASS_RULE_ID = "PREPASS";
/** Version of the pre-pass detection logic recorded in Evidence. */
export const PREPASS_RULE_VERSION = 1;
/** Confidence_Level of pre-pass Evidence: these anomalies propose no Match. */
export const PREPASS_CONFIDENCE_LEVEL: ConfidenceLevel = "Low";

/** Outcome of the pre-pass. */
export interface PrepassResult {
  /** Potential_Duplicate, Reference_Collision and Currency_Mismatch anomalies, sorted by Anomaly ID. */
  readonly anomalies: readonly Anomaly[];
  /** Every movement in a Potential_Duplicate group; Matches involving them are never Auto_Reconciled (Req 6.7). */
  readonly potentialDuplicateIds: ReadonlySet<string>;
  /** Every movement in a Reference_Collision group; Matches involving them are never Auto_Reconciled (Req 6.18). */
  readonly referenceCollisionIds: ReadonlySet<string>;
  /** Every movement in at least one Currency_Mismatch pair (Req 6.6). */
  readonly currencyMismatchIds: ReadonlySet<string>;
}

/**
 * True when a bank and a ledger movement form a Currency_Mismatch pair (Req 6.6):
 * equal non-empty Normalized_Reference and different Currency_Code. No Match may
 * be created for such a pair.
 */
export function isCurrencyMismatchPair(bank: Movement, ledger: Movement): boolean {
  return (
    bank.normalizedReference !== "" &&
    bank.normalizedReference === ledger.normalizedReference &&
    bank.signedAmount.currency !== ledger.signedAmount.currency
  );
}

// ---------------------------------------------------------------- helpers

type ComparedFields = Record<string, string | boolean | null>;

/** Smallest valid Max_Candidates_Per_Movement; also keeps half the cap at least 1. */
const MIN_GROUP_CAP = 2;

function effectiveCap(maxCandidatesPerMovement: number): number {
  // The Rule_Config is validated before the engine runs (2–100). This only
  // guarantees termination and a non-empty chunk for a value that skipped validation.
  return Number.isSafeInteger(maxCandidatesPerMovement) && maxCandidatesPerMovement >= MIN_GROUP_CAP
    ? maxCandidatesPerMovement
    : MIN_GROUP_CAP;
}

/**
 * Splits `items` (already in Movement_ID order) into the fewest consecutive
 * chunks of at most `max` items, with sizes differing by at most one.
 */
export function chunkBalanced<T>(items: readonly T[], max: number): T[][] {
  const size = Math.max(1, max);
  if (items.length <= size) return [[...items]];
  const count = Math.ceil(items.length / size);
  const base = Math.floor(items.length / count);
  const larger = items.length % count; // the first `larger` chunks get one extra item
  const chunks: T[][] = [];
  let start = 0;
  for (let i = 0; i < count; i += 1) {
    const end = start + base + (i < larger ? 1 : 0);
    chunks.push(items.slice(start, end));
    start = end;
  }
  return chunks;
}

function referenceMatchKind(movements: readonly Movement[]): ReferenceMatchKind {
  const first = movements[0]?.originalReference.trim();
  return movements.every((m) => m.originalReference.trim() === first) ? "Exact" : "Normalized";
}

function chunkFields(groupSize: number, index: number, count: number): ComparedFields {
  return { groupSize: String(groupSize), chunkIndex: String(index + 1), chunkCount: String(count) };
}

function memberFields(prefix: string, members: readonly IndexedMovement[], withCurrency: boolean): ComparedFields {
  const fields: ComparedFields = {};
  members.forEach((entry, i) => {
    fields[`${prefix}.${String(i)}.originalReference`] = entry.movement.originalReference;
    if (withCurrency) fields[`${prefix}.${String(i)}.currency`] = entry.movement.signedAmount.currency;
  });
  return fields;
}

function buildAnomaly(
  type: AnomalyType,
  members: readonly IndexedMovement[],
  comparedFields: ComparedFields,
  dateDifferenceDays?: number,
): Anomaly {
  const movementIds = sortedUniqueIds(members.map((e) => e.movement.movementId));
  const evidence: Evidence = {
    ruleId: PREPASS_RULE_ID,
    ruleVersion: PREPASS_RULE_VERSION,
    movementIds,
    comparedFields,
    confidenceLevel: PREPASS_CONFIDENCE_LEVEL,
    ...(dateDifferenceDays === undefined ? {} : { dateDifferenceDays }),
  };
  return { anomalyId: anomalyId(type, movementIds), type, movementIds: [...movementIds], evidence };
}

// ---------------------------------------------------------------- detectors

/** Potential_Duplicate anomalies of one side (Req 6.7); adds every group member to `flagged`. */
export function detectPotentialDuplicates(side: SideIndex, maxCandidatesPerMovement: number, flagged: Set<string>): Anomaly[] {
  const cap = effectiveCap(maxCandidatesPerMovement);
  const anomalies: Anomaly[] = [];
  for (const bucket of multiMemberBuckets(side.byDuplicateSignature)) {
    const members = bucket.byId;
    const first = members[0]?.movement;
    if (first === undefined) continue;
    for (const entry of members) flagged.add(entry.movement.movementId);

    const byReference = first.normalizedReference !== "";
    const shared: ComparedFields = {
      source: side.side,
      date: first.date,
      "signedAmount.minorUnits": first.signedAmount.minorUnits.toString(),
      "signedAmount.currency": first.signedAmount.currency,
      "signedAmount.scale": String(first.signedAmount.scale),
      signatureBasis: byReference ? "reference" : "description",
      ...(byReference ? { normalizedReference: first.normalizedReference } : { description: first.description }),
    };
    const chunks = chunkBalanced(members, cap);
    chunks.forEach((chunk, i) => {
      const fields: ComparedFields = {
        ...shared,
        ...chunkFields(members.length, i, chunks.length),
        ...(byReference
          ? { referenceMatchKind: referenceMatchKind(chunk.map((e) => e.movement)), ...memberFields("members", chunk, false) }
          : {}),
      };
      anomalies.push(buildAnomaly("Potential_Duplicate", chunk, fields));
    });
  }
  return anomalies;
}

/**
 * Reference_Collision anomalies of one side (Req 6.18); adds every group member
 * to `flagged`. A reference group whose members all share one duplicate
 * signature is exactly one Potential_Duplicate group (the signature contains
 * the reference) and is skipped. Chunks of one Potential_Duplicate group count
 * as one Potential_Duplicate Anomaly for this test.
 */
export function detectReferenceCollisions(side: SideIndex, maxCandidatesPerMovement: number, flagged: Set<string>): Anomaly[] {
  const cap = effectiveCap(maxCandidatesPerMovement);
  const anomalies: Anomaly[] = [];
  for (const bucket of multiMemberBuckets(side.byUnscopedRef)) {
    const members = bucket.byId;
    const first = members[0]?.movement;
    if (first === undefined) continue;
    const signature = duplicateSignatureKey(first);
    if (members.every((e) => duplicateSignatureKey(e.movement) === signature)) continue;
    for (const entry of members) flagged.add(entry.movement.movementId);

    const chunks = chunkBalanced(members, cap);
    chunks.forEach((chunk, i) => {
      const fields: ComparedFields = {
        source: side.side,
        normalizedReference: first.normalizedReference,
        referenceMatchKind: referenceMatchKind(chunk.map((e) => e.movement)),
        ...chunkFields(members.length, i, chunks.length),
        ...memberFields("members", chunk, true),
      };
      anomalies.push(buildAnomaly("Reference_Collision", chunk, fields));
    });
  }
  return anomalies;
}

/** Members grouped by Currency_Code, keys in ascending order, members kept in Movement_ID order. */
function byCurrency(members: readonly IndexedMovement[]): Map<string, IndexedMovement[]> {
  const groups = new Map<string, IndexedMovement[]>();
  for (const entry of members) {
    const currency = entry.movement.signedAmount.currency;
    const list = groups.get(currency);
    if (list === undefined) groups.set(currency, [entry]);
    else list.push(entry);
  }
  return new Map([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Currency_Mismatch anomalies (Req 6.6): one group per (Normalized_Reference,
 * bank currency, ledger currency) with different currencies; adds every
 * involved movement to `flagged`.
 */
export function detectCurrencyMismatches(
  indexes: CandidateIndexes,
  maxCandidatesPerMovement: number,
  flagged: Set<string>,
): Anomaly[] {
  const half = Math.floor(effectiveCap(maxCandidatesPerMovement) / 2);
  const anomalies: Anomaly[] = [];
  for (const [key, bankBucket] of indexes.bank.byUnscopedRef) {
    const ledgerBucket = indexes.ledger.byUnscopedRef.get(key);
    if (ledgerBucket === undefined) continue;
    const bankGroups = byCurrency(bankBucket.byId);
    const ledgerGroups = byCurrency(ledgerBucket.byId);
    for (const [bankCurrency, bankMembers] of bankGroups) {
      for (const [ledgerCurrency, ledgerMembers] of ledgerGroups) {
        if (bankCurrency === ledgerCurrency) continue;
        const reference = bankMembers[0]?.movement.normalizedReference ?? "";
        for (const entry of [...bankMembers, ...ledgerMembers]) flagged.add(entry.movement.movementId);

        const bankChunks = chunkBalanced(bankMembers, half);
        const ledgerChunks = chunkBalanced(ledgerMembers, half);
        const count = Math.max(bankChunks.length, ledgerChunks.length);
        for (let i = 0; i < count; i += 1) {
          // i < count, so i % length is unique on the longer side: no two chunks repeat a combination.
          const bankChunk = bankChunks[i % bankChunks.length] ?? [];
          const ledgerChunk = ledgerChunks[i % ledgerChunks.length] ?? [];
          const both = [...bankChunk, ...ledgerChunk];
          const fields: ComparedFields = {
            normalizedReference: reference,
            referenceMatchKind: referenceMatchKind(both.map((e) => e.movement)),
            "bank.currency": bankCurrency,
            "ledger.currency": ledgerCurrency,
            bankGroupSize: String(bankMembers.length),
            ledgerGroupSize: String(ledgerMembers.length),
            chunkIndex: String(i + 1),
            chunkCount: String(count),
            ...memberFields("bank", bankChunk, false),
            ...memberFields("ledger", ledgerChunk, false),
          };
          const [onlyBank] = bankChunk;
          const [onlyLedger] = ledgerChunk;
          const pairDays =
            bankChunk.length === 1 && ledgerChunk.length === 1 && onlyBank !== undefined && onlyLedger !== undefined
              ? dayDifference(onlyBank, onlyLedger)
              : undefined;
          anomalies.push(buildAnomaly("Currency_Mismatch", both, fields, pairDays));
        }
      }
    }
  }
  return anomalies;
}

function compareAnomalyIds(a: Anomaly, b: Anomaly): number {
  return a.anomalyId < b.anomalyId ? -1 : a.anomalyId > b.anomalyId ? 1 : 0;
}

/**
 * Runs every pre-pass detector. `maxCandidatesPerMovement` is the validated
 * Rule_Config value (2–100) and bounds the movements listed per Anomaly.
 */
export function detectPrepassAnomalies(indexes: CandidateIndexes, maxCandidatesPerMovement: number): PrepassResult {
  const potentialDuplicateIds = new Set<string>();
  const referenceCollisionIds = new Set<string>();
  const currencyMismatchIds = new Set<string>();
  const anomalies = [
    ...detectPotentialDuplicates(indexes.bank, maxCandidatesPerMovement, potentialDuplicateIds),
    ...detectPotentialDuplicates(indexes.ledger, maxCandidatesPerMovement, potentialDuplicateIds),
    ...detectReferenceCollisions(indexes.bank, maxCandidatesPerMovement, referenceCollisionIds),
    ...detectReferenceCollisions(indexes.ledger, maxCandidatesPerMovement, referenceCollisionIds),
    ...detectCurrencyMismatches(indexes, maxCandidatesPerMovement, currencyMismatchIds),
  ].sort(compareAnomalyIds);
  return Object.freeze({
    anomalies: Object.freeze(anomalies),
    potentialDuplicateIds,
    referenceCollisionIds,
    currencyMismatchIds,
  });
}
