import {
  MINOR_UNITS_TEXT_PATTERN,
  formatMoney,
  isCurrencyCodeFormat,
  type Anomaly,
  type Money,
  type MovementSource,
  type ReconciliationResult,
  type Scale,
  type VerifiedFact,
} from "@fiscalbridge/financial-contracts";

/*
 * Typed, defensive reads of Anomaly Evidence and the verified-fact vocabulary
 * shared by the deterministic explainer and the Explanation validator.
 *
 * `comparedFields` is a string-keyed record whose shape depends on the engine
 * component that produced it (pair Evidence `bank.*` / `ledger.*`, ambiguity
 * Evidence `probe.*` / `candidates.<i>.*`, pre-pass signature fields and
 * `members.<i>.*`, classification fields). Every reader returns `undefined`
 * for a missing or malformed value instead of throwing, so any contract-valid
 * Anomaly can be explained.
 *
 * Verified-fact convention (Requirement 10.5, 10.14):
 *  - With `movementId`: a field of that movement. `field` is one of
 *    MOVEMENT_FACT_FIELDS. `signedAmount` is a canonical decimal string at the
 *    movement's Scale (`formatMinorUnits`) with `currency` set; `currency` is a
 *    Currency_Code; `movementStatus` is the Movement_Status in the
 *    Reconciliation_Result.
 *  - Without `movementId`: a value of the Evidence itself. `field` is one of
 *    EVIDENCE_FACT_FIELDS. Amounts (`amountDifference`, `feeMaxAmount`) are
 *    canonical decimal strings with `currency` set; counts and day differences
 *    are base-10 integer strings; `saturated` is `"true"` or `"false"`.
 * Every value is copied from the Evidence or the Reconciliation_Result, never
 * computed from imported free text. Imported free text (Original_Reference,
 * description) is never stated as a fact; Normalized_Reference values longer
 * than MAX_FACT_TEXT_LENGTH are omitted rather than truncated, because a
 * truncated value would no longer equal the Evidence value.
 */

/** Longest text value stated in a verified fact or summary (the Requirement 10.4 bound for imported text). */
export const MAX_FACT_TEXT_LENGTH = 200;

/** Fields a verified fact may state about one movement. */
export const MOVEMENT_FACT_FIELDS = [
  "source",
  "date",
  "signedAmount",
  "currency",
  "direction",
  "accountScopeId",
  "normalizedReference",
  "movementStatus",
] as const;
export type MovementFactField = (typeof MOVEMENT_FACT_FIELDS)[number];

/** Fields a verified fact may state about the Evidence as a whole. */
export const EVIDENCE_FACT_FIELDS = [
  "amountDifference",
  "dateDifferenceDays",
  "referenceMatchKind",
  "normalizedReference",
  "candidateTotal",
  "recordedCandidates",
  "saturated",
  "signatureBasis",
  "groupSize",
  "chunkIndex",
  "chunkCount",
  "bankCurrency",
  "ledgerCurrency",
  "bankGroupSize",
  "ledgerGroupSize",
  "feeKeyword",
  "feeMaxAmount",
] as const;
export type EvidenceFactField = (typeof EVIDENCE_FACT_FIELDS)[number];

type ComparedFields = Anomaly["evidence"]["comparedFields"];

const SCALE_BY_TEXT: Readonly<Record<string, Scale>> = Object.freeze({ "0": 0, "1": 1, "2": 2, "3": 3, "4": 4 });
const COUNT_TEXT = /^(?:0|[1-9]\d{0,9})$/;

/** String value of `key`, or `undefined` when absent or not a string. */
export function textField(fields: ComparedFields, key: string): string | undefined {
  if (!Object.hasOwn(fields, key)) return undefined;
  const value = fields[key];
  return typeof value === "string" ? value : undefined;
}

/** Boolean value of `key`, or `undefined` when absent or not a boolean. */
export function booleanField(fields: ComparedFields, key: string): boolean | undefined {
  if (!Object.hasOwn(fields, key)) return undefined;
  const value = fields[key];
  return typeof value === "boolean" ? value : undefined;
}

/** Base-10 count string of `key` (`"0"`, `"12"`), or `undefined`. */
export function countField(fields: ComparedFields, key: string): string | undefined {
  const value = textField(fields, key);
  return value !== undefined && COUNT_TEXT.test(value) ? value : undefined;
}

/** `bank` or `ledger` at `key`, or `undefined`. */
export function sourceField(fields: ComparedFields, key: string): MovementSource | undefined {
  const value = textField(fields, key);
  return value === "bank" || value === "ledger" ? value : undefined;
}

/** Currency_Code at `key`, or `undefined` when absent or malformed. */
export function currencyField(fields: ComparedFields, key: string): string | undefined {
  const value = textField(fields, key);
  return isCurrencyCodeFormat(value) ? value : undefined;
}

/**
 * Money recorded as `<prefix>.minorUnits`, `<prefix>.currency` and
 * `<prefix>.scale` strings. bigint only; `undefined` when any part is missing
 * or malformed.
 */
export function moneyField(fields: ComparedFields, prefix: string): Money | undefined {
  const minor = textField(fields, `${prefix}.minorUnits`);
  const currency = currencyField(fields, `${prefix}.currency`);
  const scaleText = textField(fields, `${prefix}.scale`);
  if (minor === undefined || !MINOR_UNITS_TEXT_PATTERN.test(minor) || currency === undefined || scaleText === undefined) {
    return undefined;
  }
  if (!Object.hasOwn(SCALE_BY_TEXT, scaleText)) return undefined;
  const scale = SCALE_BY_TEXT[scaleText];
  if (scale === undefined) return undefined;
  return { minorUnits: BigInt(minor), currency, scale };
}

/** Minor_Units string at `key` as Money in the currency and Scale of `like`, or `undefined`. */
export function minorUnitsField(fields: ComparedFields, key: string, like: Money): Money | undefined {
  const minor = textField(fields, key);
  if (minor === undefined || !MINOR_UNITS_TEXT_PATTERN.test(minor)) return undefined;
  return { minorUnits: BigInt(minor), currency: like.currency, scale: like.scale };
}

/** Text short enough to state in a fact or summary, else `undefined`. */
export function boundedText(value: string | undefined): string | undefined {
  return value !== undefined && value.length <= MAX_FACT_TEXT_LENGTH ? value : undefined;
}

/** Movement_Status of `movementId` in the Reconciliation_Result, as text. */
export function movementStatusOf(run: ReconciliationResult, movementId: string): string | undefined {
  return Object.hasOwn(run.movementStatus, movementId) ? run.movementStatus[movementId] : undefined;
}

/**
 * Bank and ledger Movement_IDs of pair Evidence, taken from the Match of the
 * Reconciliation_Result with the same rule ID and the same two movements.
 * `undefined` when no such Match exists.
 */
export function pairSides(
  anomaly: Anomaly,
  run: ReconciliationResult,
): { readonly bankId: string; readonly ledgerId: string } | undefined {
  const ids = anomaly.evidence.movementIds;
  if (ids.length !== 2) return undefined;
  const match = run.matches.find(
    (m) =>
      m.ruleId === anomaly.evidence.ruleId &&
      m.bankMovementId !== m.ledgerMovementId &&
      ids.includes(m.bankMovementId) &&
      ids.includes(m.ledgerMovementId),
  );
  return match === undefined ? undefined : { bankId: match.bankMovementId, ledgerId: match.ledgerMovementId };
}

/**
 * Collects verified facts in insertion order. Movement facts are accepted only
 * for Movement_IDs of the Anomaly Evidence, and only one fact per
 * (Movement_ID, field) pair is kept, so every fact can be checked against the
 * Evidence by the validator.
 */
export class FactCollector {
  readonly #evidenceIds: ReadonlySet<string>;
  readonly #seen = new Set<string>();
  readonly #facts: VerifiedFact[] = [];

  constructor(anomaly: Anomaly) {
    this.#evidenceIds = new Set(anomaly.evidence.movementIds);
  }

  /** A fact about the Evidence. Ignored when `value` is undefined or too long. */
  evidence(field: EvidenceFactField, value: string | undefined, currency?: string): void {
    this.#push(undefined, field, value, currency);
  }

  /** A fact about one movement. Ignored when the movement is not in the Evidence or `value` is undefined. */
  movement(movementId: string, field: MovementFactField, value: string | undefined, currency?: string): void {
    if (!this.#evidenceIds.has(movementId)) return;
    this.#push(movementId, field, value, currency);
  }

  /** `signedAmount` and `currency` facts of one movement. */
  movementAmount(movementId: string, amount: Money | undefined): void {
    if (amount === undefined) return;
    this.movement(movementId, "signedAmount", formatMoney(amount), amount.currency);
    this.movement(movementId, "currency", amount.currency);
  }

  /** An amount fact about the Evidence. */
  evidenceAmount(field: "amountDifference" | "feeMaxAmount", amount: Money | undefined): void {
    if (amount === undefined) return;
    this.evidence(field, formatMoney(amount), amount.currency);
  }

  facts(): VerifiedFact[] {
    return [...this.#facts];
  }

  #push(movementId: string | undefined, field: string, value: string | undefined, currency: string | undefined): void {
    const bounded = boundedText(value);
    if (bounded === undefined) return;
    const key = `${movementId ?? ""}\u0000${field}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.#facts.push({
      ...(movementId === undefined ? {} : { movementId }),
      field,
      value: bounded,
      ...(isCurrencyCodeFormat(currency) ? { currency } : {}),
    });
  }
}
