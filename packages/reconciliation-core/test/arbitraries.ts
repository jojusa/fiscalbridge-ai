/**
 * Shared fast-check generators for the Reconciliation_Engine property tests
 * (Requirement 7.13; Properties 10–20 and 21).
 *
 * Every generated input is a valid engine input:
 *  - Movement_IDs are unique across bank and ledger (`BANK-nnnnn`, `LEDGER-nnnnn`);
 *  - currencies come from the default Currency_Table with its Scale;
 *  - Direction agrees with the sign of the Signed_Amount;
 *  - amounts are non-zero unless `zeroAmounts` is set, in which case zero
 *    movements carry the `AMOUNT_ZERO` review flag (financial invariant 6);
 *  - amounts stay within Amount_Text_Limits (|minor| < 10^(15+Scale)), including
 *    values above 2^53 for every currency whose Scale allows them;
 *  - the Normalized_Reference is computed from the Original_Reference with the
 *    importer's normalization (mirrored locally: core tests may import only
 *    `financial-contracts`).
 *
 * Inputs are biased to stress the engine. Each sample first picks small pools
 * (currencies, Account_Scope_IDs, references, amounts, a run of consecutive
 * calendar days), then draws movements from them, so equal amounts, repeated
 * references, ambiguity and candidate-cap saturation are frequent. Ledger
 * movements are mostly "echoes" of bank movements: same amount and reference,
 * shifted dates, rendered with a different reference spelling (characters that
 * normalization removes), sometimes with a small amount difference (R4), an
 * opposite Direction, another currency or another Account_Scope_ID.
 */
import fc from "fast-check";
import {
  DEFAULT_CURRENCY_TABLE,
  RULE_IDS,
  formatMinorUnits,
  type CurrencyCode,
  type CurrencyTable,
  type Movement,
  type RuleConfig,
  type RuleId,
  type Scale,
} from "@fiscalbridge/financial-contracts";
import { createDefaultRuleConfig, type ReconcileOptions } from "../src/index.js";

// ---------------------------------------------------------------- constants

export const TWO_POW_53 = 2n ** 53n;

/** Currency_Table used by every generated input. */
export const ARBITRARY_CURRENCY_TABLE: CurrencyTable = DEFAULT_CURRENCY_TABLE;

/** Options to pass to `reconcile` for generated inputs. */
export const RECONCILE_OPTIONS: ReconcileOptions = Object.freeze({ currencyTable: ARBITRARY_CURRENCY_TABLE });

/** Currencies drawn by the generators: Scale 2 (COP, USD), Scale 0 (JPY) and Scale 3 (KWD). */
export const STRESS_CURRENCIES: readonly CurrencyCode[] = Object.freeze(["COP", "USD", "JPY", "KWD"]);

/** Synthetic Account_Scope_IDs. */
export const ACCOUNT_SCOPES: readonly string[] = Object.freeze(["DEMO-ACC-001", "DEMO-ACC-002", "DEMO-ACC-003"]);

/** Canonical references, already in Normalized_Reference form. */
export const CANONICAL_REFERENCES: readonly string[] = Object.freeze(["INV001", "INV002", "PAY77", "REF2026A", "X9"]);

/** Original_Reference texts whose Normalized_Reference is empty. */
const EMPTY_REFERENCE_TEXTS: readonly string[] = Object.freeze(["", " ", "--", "#", "·/·"]);

/** Descriptions: fee keywords (after normalization), plain text and a formula-looking literal. */
const DESCRIPTIONS: readonly string[] = Object.freeze([
  "Comisión manejo cuenta",
  "GMF 4x1000",
  "Bank fee monthly",
  "Transferencia proveedor DEMO-SUP-001",
  "Pago cliente DEMO-CLI-002",
  "Depósito sucursal",
  "=SUM(A1:A2)",
]);

/**
 * Runs of consecutive calendar days, so a difference of index equals a
 * difference in days: a leap-year February, a non-leap February and a year end.
 */
export const DATE_CLUSTERS: readonly (readonly string[])[] = Object.freeze([
  Object.freeze([
    "2028-02-24", "2028-02-25", "2028-02-26", "2028-02-27", "2028-02-28",
    "2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03", "2028-03-04",
  ]),
  Object.freeze([
    "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28",
    "2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05",
  ]),
  Object.freeze([
    "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
    "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05",
  ]),
]);

/** Amount differences added by ledger echoes: inside and outside the default R4 limits. */
const AMOUNT_DELTAS: readonly bigint[] = Object.freeze([1n, 50n, 499n, 1_500n, 1_000_000n]);

/** Largest delta in AMOUNT_DELTAS; magnitudes leave this much headroom below the limit. */
const MAX_DELTA = 1_000_000n;

const MAGNITUDE_COUNT = 6;

// ---------------------------------------------------------------- helpers

/** Scale of a currency in the generators' Currency_Table. */
export function scaleOf(currency: CurrencyCode): Scale {
  const scale = ARBITRARY_CURRENCY_TABLE.scaleOf(currency);
  if (!scale.ok) throw new Error(`Currency ${currency} is not in the generator Currency_Table`);
  return scale.value;
}

/**
 * Positive Minor_Units magnitudes for a Scale, all within Amount_Text_Limits
 * after adding any AMOUNT_DELTAS value. Index 0 is a fee-sized amount; indexes
 * 3 and 4 are above 2^53 when the Scale allows it (Scale ≥ 2); index 5 is the
 * largest magnitude used.
 */
export function magnitudesFor(scale: Scale): readonly bigint[] {
  const unit = 10n ** BigInt(scale);
  const ceiling = 10n ** BigInt(15 + scale) - 1n - MAX_DELTA;
  const large = TWO_POW_53 + 98_765n < ceiling ? [TWO_POW_53 + 1n, TWO_POW_53 + 98_765n] : [ceiling - 1n, 10n ** 14n + 7n];
  return [15n * unit, 12_345n * unit, 999_999n * unit + 7n, ...large, ceiling];
}

/**
 * Normalized_Reference exactly as the Importer computes it: Unicode NFKD,
 * combining marks removed, upper-cased, every character outside A–Z and 0–9
 * removed.
 */
export function normalizeReference(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** Spelling of a canonical reference that normalizes back to it. */
export interface ReferenceVariant {
  readonly lower: boolean;
  readonly accents: boolean;
  readonly fullwidth: boolean;
  readonly separator: string;
  readonly pad: boolean;
}

const ACCENTED: Readonly<Record<string, string>> = Object.freeze({
  A: "Á",
  E: "É",
  I: "Í",
  O: "Ó",
  U: "Ú",
  N: "Ñ",
  C: "Ç",
});

const FULLWIDTH_OFFSET = 0xfee0;

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

/**
 * Renders a canonical reference (`[A-Z0-9]*`) with only characters that
 * normalization removes or folds: lower case, accents, fullwidth forms, a
 * separator between letter and digit runs, surrounding spaces. For example
 * `INV001` → `inv-001`, `ÍNV 001`, `ＩＮＶ001`. `normalizeReference` of the
 * result is the canonical reference.
 */
export function renderReference(canonical: string, variant: ReferenceVariant): string {
  let out = "";
  let previous: string | undefined;
  for (const ch of canonical) {
    if (previous !== undefined && isDigit(previous) !== isDigit(ch)) out += variant.separator;
    const accented = variant.accents ? ACCENTED[ch] : undefined;
    if (accented !== undefined) out += accented;
    else if (variant.fullwidth) out += String.fromCodePoint((ch.codePointAt(0) ?? 0) + FULLWIDTH_OFFSET);
    else out += ch;
    previous = ch;
  }
  if (variant.lower) out = out.toLowerCase();
  return variant.pad ? ` ${out} ` : out;
}

/** Identity spelling: `renderReference(c, PLAIN_VARIANT) === c`. */
export const PLAIN_VARIANT: ReferenceVariant = Object.freeze({
  lower: false,
  accents: false,
  fullwidth: false,
  separator: "",
  pad: false,
});

/** Mostly `fallback`, sometimes a value of `arb` (about one in `odds + 1`). */
function rarely<T>(arb: fc.Arbitrary<T>, fallback: T, odds = 6): fc.Arbitrary<T> {
  return fc.oneof({ weight: odds, arbitrary: fc.constant(fallback) }, { weight: 1, arbitrary: arb });
}

function clampIndex(index: number, length: number): number {
  return Math.min(Math.max(index, 0), length - 1);
}

// ---------------------------------------------------------------- reference variants

export const referenceVariantArb: fc.Arbitrary<ReferenceVariant> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(PLAIN_VARIANT) },
  {
    weight: 3,
    arbitrary: fc
      .record({
        lower: fc.boolean(),
        accents: fc.boolean(),
        fullwidth: fc.boolean(),
        separator: fc.constantFrom("", "-", " ", ".", "/", "_", " #"),
        pad: fc.boolean(),
      })
      .map((v): ReferenceVariant => ({ ...v })),
  },
);

// ---------------------------------------------------------------- pools and specs

interface Pools {
  readonly currencies: readonly CurrencyCode[];
  readonly scopes: readonly string[];
  readonly references: readonly string[];
  readonly magnitudeIndexes: readonly number[];
  readonly dates: readonly string[];
  readonly dateSpread: number;
}

const poolsArb: fc.Arbitrary<Pools> = fc
  .record({
    currencies: fc.oneof(
      { weight: 2, arbitrary: fc.constant(["COP"]) },
      { weight: 3, arbitrary: fc.subarray([...STRESS_CURRENCIES], { minLength: 1 }) },
    ),
    scopes: fc.oneof(
      { weight: 3, arbitrary: fc.constant(["DEMO-ACC-001"]) },
      { weight: 2, arbitrary: fc.subarray([...ACCOUNT_SCOPES], { minLength: 1 }) },
    ),
    references: fc.subarray([...CANONICAL_REFERENCES], { minLength: 1, maxLength: 3 }),
    magnitudeIndexes: fc.subarray(
      Array.from({ length: MAGNITUDE_COUNT }, (_, i) => i),
      { minLength: 1, maxLength: 3 },
    ),
    dates: fc.constantFrom(...DATE_CLUSTERS),
    dateSpread: fc.integer({ min: 1, max: 10 }),
  })
  .map((p): Pools => ({ ...p }));

interface MovementSpec {
  readonly currency: CurrencyCode;
  readonly scope: string;
  /** Canonical reference or "" for an empty Normalized_Reference. */
  readonly reference: string;
  readonly variant: ReferenceVariant;
  readonly emptyText: string;
  readonly magnitudeIndex: number;
  readonly negative: boolean;
  readonly dateIndex: number;
  readonly description: string;
  readonly withExternalId: boolean;
  readonly zero: boolean;
}

function movementSpecArb(pools: Pools, zeroAmounts: boolean): fc.Arbitrary<MovementSpec> {
  return fc
    .record({
      currency: fc.constantFrom(...pools.currencies),
      scope: fc.constantFrom(...pools.scopes),
      reference: fc.oneof(
        { weight: 4, arbitrary: fc.constantFrom(...pools.references) },
        { weight: 1, arbitrary: fc.constant("") },
      ),
      variant: referenceVariantArb,
      emptyText: fc.constantFrom(...EMPTY_REFERENCE_TEXTS),
      magnitudeIndex: fc.constantFrom(...pools.magnitudeIndexes),
      negative: fc.boolean(),
      dateIndex: fc.nat({ max: pools.dateSpread - 1 }),
      description: fc.constantFrom(...DESCRIPTIONS),
      withExternalId: fc.boolean(),
      zero: zeroAmounts ? rarely(fc.constant(true), false, 8) : fc.constant(false),
    })
    .map((s): MovementSpec => ({ ...s }));
}

/** A ledger movement derived from a bank movement spec. */
interface EchoSpec {
  readonly source: number;
  readonly dateShift: number;
  readonly delta: bigint;
  readonly flipSign: boolean;
  readonly switchCurrency: CurrencyCode | undefined;
  readonly switchScope: string | undefined;
  readonly dropReference: boolean;
  readonly sameText: boolean;
  readonly variant: ReferenceVariant;
}

const echoSpecArb: fc.Arbitrary<EchoSpec> = fc
  .record({
    source: fc.nat({ max: 1_000 }),
    dateShift: fc.integer({ min: -4, max: 4 }),
    delta: fc.oneof({ weight: 3, arbitrary: fc.constant(0n) }, { weight: 2, arbitrary: fc.constantFrom(...AMOUNT_DELTAS) }),
    flipSign: rarely(fc.constant(true), false),
    switchCurrency: rarely<CurrencyCode | undefined>(fc.constantFrom(...STRESS_CURRENCIES), undefined, 8),
    switchScope: rarely<string | undefined>(fc.constantFrom(...ACCOUNT_SCOPES), undefined, 8),
    dropReference: rarely(fc.constant(true), false, 8),
    sameText: fc.boolean(),
    variant: referenceVariantArb,
  })
  .map((e): EchoSpec => ({ ...e }));

interface MovementFields {
  readonly currency: CurrencyCode;
  readonly scope: string;
  readonly referenceText: string;
  readonly minorUnits: bigint;
  readonly date: string;
  readonly description: string;
  readonly externalId: string | undefined;
}

function referenceTextOf(spec: MovementSpec): string {
  return spec.reference === "" ? spec.emptyText : renderReference(spec.reference, spec.variant);
}

function signedMinor(currency: CurrencyCode, magnitudeIndex: number, delta: bigint, negative: boolean, zero: boolean): bigint {
  if (zero) return 0n;
  const magnitude = (magnitudesFor(scaleOf(currency))[magnitudeIndex] ?? 1n) + delta;
  return negative ? -magnitude : magnitude;
}

function specFields(spec: MovementSpec, pools: Pools, externalId: string): MovementFields {
  return {
    currency: spec.currency,
    scope: spec.scope,
    referenceText: referenceTextOf(spec),
    minorUnits: signedMinor(spec.currency, spec.magnitudeIndex, 0n, spec.negative, spec.zero),
    date: pools.dates[clampIndex(spec.dateIndex, pools.dates.length)] ?? "2026-03-10",
    description: spec.description,
    externalId: spec.withExternalId ? externalId : undefined,
  };
}

function echoFields(echo: EchoSpec, seed: MovementSpec, pools: Pools): MovementFields {
  const currency = echo.switchCurrency ?? seed.currency;
  const reference = echo.dropReference ? "" : seed.reference;
  const referenceText =
    reference === "" ? seed.emptyText : echo.sameText ? referenceTextOf(seed) : renderReference(reference, echo.variant);
  return {
    currency,
    scope: echo.switchScope ?? seed.scope,
    referenceText,
    minorUnits: signedMinor(currency, seed.magnitudeIndex, echo.delta, seed.negative !== echo.flipSign, seed.zero && echo.delta === 0n),
    date: pools.dates[clampIndex(seed.dateIndex + echo.dateShift, pools.dates.length)] ?? "2026-03-10",
    description: seed.description,
    externalId: undefined,
  };
}

function buildMovement(movementId: string, sourceRowNumber: number, f: MovementFields): Movement {
  const scale = scaleOf(f.currency);
  const amountText = formatMinorUnits(f.minorUnits, scale);
  const movement: Movement = {
    movementId,
    accountScopeId: f.scope,
    date: f.date,
    signedAmount: { minorUnits: f.minorUnits, currency: f.currency, scale },
    direction: f.minorUnits < 0n ? "Outflow" : "Inflow",
    originalAmountText: amountText,
    originalReference: f.referenceText,
    normalizedReference: normalizeReference(f.referenceText),
    description: f.description,
    originalValues: {
      date: f.date,
      amount: amountText,
      currency: f.currency,
      reference: f.referenceText,
      description: f.description,
    },
    sourceRowNumber,
  };
  if (f.externalId !== undefined) movement.externalId = f.externalId;
  if (f.minorUnits === 0n) movement.reviewFlags = ["AMOUNT_ZERO"];
  return movement;
}

function uniqueIdNumbersArb(count: number): fc.Arbitrary<number[]> {
  return fc.uniqueArray(fc.integer({ min: 0, max: 99_999 }), { minLength: count, maxLength: count });
}

function movementIdOf(prefix: "BANK" | "LEDGER", n: number): string {
  return `${prefix}-${String(n).padStart(5, "0")}`;
}

// ---------------------------------------------------------------- Rule_Config

const LIMIT_VALUES: readonly bigint[] = Object.freeze([0n, 1n, 500n, 1_500n, 500_000n, 1_000_000n]);
const BPS_VALUES: readonly number[] = Object.freeze([0, 1, 50, 2_500, 10_000]);

function perCurrencyArb<T>(codes: readonly CurrencyCode[], valueArb: fc.Arbitrary<T>): fc.Arbitrary<Record<CurrencyCode, T>> {
  return fc
    .tuple(...codes.map((code) => fc.option(valueArb, { nil: undefined }).map((value) => [code, value] as const)))
    .map((entries) => {
      const out: Record<CurrencyCode, T> = {};
      for (const [code, value] of entries) if (value !== undefined) out[code] = value;
      return out;
    });
}

/**
 * Valid Rule_Configs for `table`, biased to small Max_Candidates_Per_Movement
 * (2–5) so candidate-cap saturation is frequent, small Date_Tolerance_Days,
 * both R3 auto-accept values, occasional rule subsets, per-currency limits that
 * are the defaults or drawn from a small set (missing currency → 0), and an
 * optional Amount_Difference_Limit_Bps.
 */
export function ruleConfigArb(table: CurrencyTable = ARBITRARY_CURRENCY_TABLE): fc.Arbitrary<RuleConfig> {
  const base = createDefaultRuleConfig(table);
  const codes = table.codes;
  return fc
    .record({
      version: fc.integer({ min: 1, max: 3 }),
      enabledRules: fc.oneof(
        { weight: 4, arbitrary: fc.constant<readonly RuleId[]>(RULE_IDS) },
        { weight: 1, arbitrary: fc.subarray([...RULE_IDS]) },
      ),
      dateToleranceDays: fc.oneof(
        { weight: 4, arbitrary: fc.integer({ min: 0, max: 4 }) },
        { weight: 1, arbitrary: fc.integer({ min: 0, max: 31 }) },
      ),
      r3AutoAccept: fc.boolean(),
      maxCandidatesPerMovement: fc.oneof(
        { weight: 4, arbitrary: fc.integer({ min: 2, max: 5 }) },
        { weight: 1, arbitrary: fc.constantFrom(20, 100) },
      ),
      amountDifferenceLimit: fc.oneof(
        { weight: 3, arbitrary: fc.constant(base.amountDifferenceLimit) },
        { weight: 1, arbitrary: perCurrencyArb(codes, fc.constantFrom(...LIMIT_VALUES)) },
      ),
      amountDifferenceLimitBps: rarely<Record<CurrencyCode, number> | undefined>(
        perCurrencyArb(codes, fc.constantFrom(...BPS_VALUES)),
        undefined,
        3,
      ),
      feeMaxAmount: fc.oneof(
        { weight: 3, arbitrary: fc.constant(base.feeMaxAmount) },
        { weight: 1, arbitrary: perCurrencyArb(codes, fc.constantFrom(...LIMIT_VALUES)) },
      ),
    })
    .map((p): RuleConfig => {
      const config: RuleConfig = {
        contractVersion: base.contractVersion,
        version: p.version,
        enabledRules: [...p.enabledRules],
        dateToleranceDays: p.dateToleranceDays,
        amountDifferenceLimit: { ...p.amountDifferenceLimit },
        r3AutoAccept: p.r3AutoAccept,
        maxCandidatesPerMovement: p.maxCandidatesPerMovement,
        feeKeywords: [...base.feeKeywords],
        feeMaxAmount: { ...p.feeMaxAmount },
        groupMatching: false,
      };
      if (p.amountDifferenceLimitBps !== undefined) config.amountDifferenceLimitBps = { ...p.amountDifferenceLimitBps };
      return config;
    });
}

// ---------------------------------------------------------------- engine input

export interface EngineInput {
  readonly bank: Movement[];
  readonly ledger: Movement[];
  readonly config: RuleConfig;
}

export interface EngineInputOptions {
  /** Maximum bank seed movements (default 14). Bank ≤ maxSeeds + 4, ledger ≤ maxSeeds + 4 + ⌈maxSeeds / 2⌉. */
  readonly maxSeeds?: number;
  /** Also generate zero-amount movements flagged `AMOUNT_ZERO` (default false). */
  readonly zeroAmounts?: boolean;
  /** Rule_Config generator (default `ruleConfigArb()`). */
  readonly config?: fc.Arbitrary<RuleConfig>;
}

/**
 * `{ bank, ledger, config }` for `reconcile(bank, ledger, config, RECONCILE_OPTIONS)`.
 *
 * Bank: seed movements plus exact repeats of some seeds (Potential_Duplicate).
 * Ledger: echoes of bank seeds (several echoes of one seed give ambiguity and
 * saturation) plus independent movements from the same pools. Either side may
 * be empty.
 */
export function engineInputArb(options: EngineInputOptions = {}): fc.Arbitrary<EngineInput> {
  const maxSeeds = options.maxSeeds ?? 14;
  const zeroAmounts = options.zeroAmounts ?? false;
  const configArb = options.config ?? ruleConfigArb();
  return poolsArb.chain((pools) => {
    const specArb = movementSpecArb(pools, zeroAmounts);
    return fc
      .record({
        seeds: fc.array(specArb, { maxLength: maxSeeds }),
        bankRepeats: fc.array(fc.nat({ max: 1_000 }), { maxLength: 4 }),
        echoes: fc.array(echoSpecArb, { maxLength: maxSeeds + 4 }),
        ledgerNoise: fc.array(specArb, { maxLength: Math.ceil(maxSeeds / 2) }),
        config: configArb,
      })
      .chain(({ seeds, bankRepeats, echoes, ledgerNoise, config }) => {
        const bankFields: MovementFields[] = seeds.map((s, i) => specFields(s, pools, `DEMO-EXT-B${String(i)}`));
        const ledgerFields: MovementFields[] = [];
        if (seeds.length > 0) {
          for (const r of bankRepeats) {
            const seed = seeds[r % seeds.length];
            if (seed !== undefined) bankFields.push(specFields(seed, pools, `DEMO-EXT-R${String(bankFields.length)}`));
          }
          for (const echo of echoes) {
            const seed = seeds[echo.source % seeds.length];
            if (seed !== undefined) ledgerFields.push(echoFields(echo, seed, pools));
          }
        }
        ledgerNoise.forEach((s, i) => ledgerFields.push(specFields(s, pools, `DEMO-EXT-L${String(i)}`)));
        return fc
          .tuple(uniqueIdNumbersArb(bankFields.length), uniqueIdNumbersArb(ledgerFields.length))
          .map(([bankIds, ledgerIds]): EngineInput => ({
            bank: bankFields.map((f, i) => buildMovement(movementIdOf("BANK", bankIds[i] ?? i), i + 2, f)),
            ledger: ledgerFields.map((f, i) => buildMovement(movementIdOf("LEDGER", ledgerIds[i] ?? i), i + 2, f)),
            config,
          }));
      });
  });
}

// ---------------------------------------------------------------- permutations

/** A random permutation of `items` (same elements, same length). */
export function shuffledArb<T>(items: readonly T[]): fc.Arbitrary<T[]> {
  return fc.shuffledSubarray([...items], { minLength: items.length, maxLength: items.length });
}

export interface PermutedEngineInput {
  readonly input: EngineInput;
  /** Same movements and Rule_Config with bank and ledger independently reordered. */
  readonly permuted: EngineInput;
}

/** An engine input and a permutation of its bank and ledger order (Property 14). */
export function permutedEngineInputArb(options: EngineInputOptions = {}): fc.Arbitrary<PermutedEngineInput> {
  return engineInputArb(options).chain((input) =>
    fc
      .tuple(shuffledArb(input.bank), shuffledArb(input.ledger))
      .map(([bank, ledger]): PermutedEngineInput => ({ input, permuted: { bank, ledger, config: input.config } })),
  );
}
