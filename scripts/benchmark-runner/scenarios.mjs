// Seeded benchmark datasets for the Benchmark_Runner (Requirement 22.1; design "Testing Strategy").
//
// `buildScenario(name, seed)` returns `{ bank, ledger }`: 5,000 bank movements
// and 5,000 ledger movements, valid inputs for `reconcile` with the default
// Rule_Config and the default Currency_Table. The same name and seed always give
// the same movements: the only source of variation is the seeded mulberry32
// PRNG of the Demo_Generator (no Math.random, no clock).
//
// Amounts are bigint Minor_Units only; Original_Amount_Text is produced by
// `formatMinorUnits` of financial-contracts. Every movement belongs to the
// synthetic account DEMO-ACC-001; names and identifiers are fictitious.
//
// Scenarios (Requirement 22.1):
// - Typical: the case mix of the Demo_Generator (R1–R4 matches, Potential_Duplicate,
//   Ambiguous_Match, Reference_Collision, Possible_Bank_Fee, Unmatched_*,
//   Currency_Mismatch) at 5,000 × 5,000 scale; amounts and references unique per
//   case, about 2% of cases above 2^53 Minor_Units, 10% of cases in USD.
// - Repeated_References: every movement of a currency (COP, USD) uses one of 10
//   references; ledger movements mostly echo bank movements (same amount, date
//   shifted by up to ±3 days, some with an R4-sized difference).
// - Identical_Amounts: every movement shares one Signed_Amount and currency
//   (COP 250,000.00 inflow); unique references, half of the ledger echoing a bank
//   reference; dates spread over 90 days.
// - Large_Ambiguity: 100 groups of 50 bank and 50 ledger movements; inside a group
//   every bank movement is a candidate of every ledger movement (same amount, same
//   date, same reference for even groups and empty reference for odd groups), so
//   every movement has 50 candidates, above Max_Candidates_Per_Movement (20).

import { DEFAULT_CURRENCY_TABLE, formatMinorUnits } from "@fiscalbridge/financial-contracts";
import { SeededRandom } from "../demo-generator/prng.mjs";

export const SCENARIO_NAMES = Object.freeze(["Typical", "Repeated_References", "Identical_Amounts", "Large_Ambiguity"]);

export const MOVEMENTS_PER_SIDE = 5_000;

const ACCOUNT_SCOPE_ID = "DEMO-ACC-001";
const DAYS = 90; // 2026-01-01 .. 2026-03-31
const TWO_POW_53 = 2n ** 53n;

// ---------------------------------------------------------------- helpers

const MONTH_LENGTHS_2026 = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** `YYYY-MM-DD` of day `index` (0-based) of 2026, clamped to 0..364. No Date object involved. */
export function dateOfDay(index) {
  let rest = Math.min(Math.max(index, 0), 364);
  let month = 0;
  while (rest >= MONTH_LENGTHS_2026[month]) {
    rest -= MONTH_LENGTHS_2026[month];
    month += 1;
  }
  return `2026-${String(month + 1).padStart(2, "0")}-${String(rest + 1).padStart(2, "0")}`;
}

/** Normalized_Reference exactly as the Importer computes it (NFKD, no marks, upper case, [A-Z0-9]). */
export function normalizeReference(text) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function scaleOf(currency) {
  const scale = DEFAULT_CURRENCY_TABLE.scaleOf(currency);
  if (!scale.ok) throw new Error(`currency ${currency} is not in the default Currency_Table`);
  return scale.value;
}

/** Builds one movement in the contracts shape (Direction from the sign, originals next to normalized values). */
function movement(prefix, index, fields) {
  const { currency, minor, day, reference, description } = fields;
  if (minor === 0n) throw new Error("benchmark movements must have a non-zero amount");
  const scale = scaleOf(currency);
  const amountText = formatMinorUnits(minor, scale);
  const date = dateOfDay(day);
  return {
    movementId: `${prefix}-${String(index).padStart(5, "0")}`,
    accountScopeId: ACCOUNT_SCOPE_ID,
    date,
    signedAmount: { minorUnits: minor, currency, scale },
    direction: minor < 0n ? "Outflow" : "Inflow",
    originalAmountText: amountText,
    originalReference: reference,
    normalizedReference: normalizeReference(reference),
    description,
    originalValues: { Date: date, Reference: reference, Description: description, Amount: amountText, Currency: currency },
    sourceRowNumber: index + 2,
  };
}

/** Collects field records per side, capped at MOVEMENTS_PER_SIDE, then turns them into movements. */
class Sides {
  constructor() {
    this.bank = [];
    this.ledger = [];
  }
  get full() {
    return this.bank.length >= MOVEMENTS_PER_SIDE && this.ledger.length >= MOVEMENTS_PER_SIDE;
  }
  addBank(fields) {
    if (this.bank.length < MOVEMENTS_PER_SIDE) this.bank.push(fields);
  }
  addLedger(fields) {
    if (this.ledger.length < MOVEMENTS_PER_SIDE) this.ledger.push(fields);
  }
  build() {
    if (this.bank.length !== MOVEMENTS_PER_SIDE || this.ledger.length !== MOVEMENTS_PER_SIDE) {
      throw new Error(`scenario produced ${String(this.bank.length)} bank and ${String(this.ledger.length)} ledger movements`);
    }
    return {
      bank: this.bank.map((f, i) => movement("BENCH-B", i, f)),
      ledger: this.ledger.map((f, i) => movement("BENCH-L", i, f)),
    };
  }
}

// ---------------------------------------------------------------- Typical

// Case weights (sum 100), mirroring the case kinds of the Demo_Generator.
const TYPICAL_CASES = Object.freeze([
  ["R1", 33],
  ["R2", 15],
  ["R3", 12],
  ["R4", 10],
  ["Potential_Duplicate", 3],
  ["Ambiguous_Match", 4],
  ["Reference_Collision", 4],
  ["Possible_Bank_Fee", 4],
  ["Unmatched_Bank", 6],
  ["Unmatched_Ledger", 6],
  ["Currency_Mismatch", 3],
]);

function pickWeighted(rng, table) {
  let roll = rng.int(0, 99);
  for (const [name, weight] of table) {
    if (roll < weight) return name;
    roll -= weight;
  }
  return table[0][0];
}

/**
 * Unique absolute amount of case `caseNo` (below 100,000): the last six digits
 * are `caseNo * 10 + digit`, so no two cases share an amount. The last digit
 * tells the kind of amount apart: base amounts end in 0 (2 when above 2^53,
 * because 2^53 ends in ...740992), the second amount of a Reference_Collision
 * case (`digit` 4) ends in 4 or 6, and R4 differences end in 5, so an R4 ledger
 * amount ends in 5 or 7 and never equals any other amount. The minimum regular
 * amount is 15,000,000.00 at Scale 2, far above every Fee_Max_Amount.
 */
function caseAmount(rng, caseNo, digit = 0) {
  const low = BigInt(caseNo) * 10n + BigInt(digit);
  if (rng.int(0, 49) === 0) return TWO_POW_53 + BigInt(rng.int(1, 1_000_000_000)) * 1_000_000n + low;
  return BigInt(rng.int(1_500, 90_000)) * 1_000_000n + low;
}

function signed(rng, magnitude) {
  return rng.int(0, 9) < 6 ? magnitude : -magnitude;
}

function buildTypical(seed) {
  const rng = new SeededRandom(seed);
  const sides = new Sides();
  for (let caseNo = 0; !sides.full; caseNo += 1) {
    if (caseNo >= 99_999) throw new Error("Typical: case numbers exhausted");
    const kind = pickWeighted(rng, TYPICAL_CASES);
    const currency = rng.int(0, 9) === 0 ? "USD" : "COP";
    const minor = signed(rng, caseAmount(rng, caseNo));
    const day = rng.int(3, DAYS - 4);
    const tag = String(caseNo).padStart(5, "0");
    const ref = `INV-${tag}`;
    const desc = `Payment DEMO-CLI-${tag}`;
    const base = { currency, minor, day, reference: ref, description: desc };
    switch (kind) {
      case "R1":
        sides.addBank(base);
        sides.addLedger({ ...base, reference: `inv ${tag}`, description: `Invoice ${tag}` });
        break;
      case "R2":
        sides.addBank(base);
        sides.addLedger({ ...base, day: day + rng.int(1, 3) * (rng.bool() ? 1 : -1), description: `Invoice ${tag}` });
        break;
      case "R3":
        sides.addBank({ ...base, reference: `TRX-${tag}-A` });
        sides.addLedger({ ...base, day: day + rng.int(0, 3), reference: `DOC-${tag}-B`, description: `Invoice ${tag}` });
        break;
      case "R4": {
        const delta = 5n + 10n * BigInt(rng.int(0, 9_999));
        sides.addBank(base);
        sides.addLedger({ ...base, minor: minor < 0n ? minor - delta : minor + delta, day: day + rng.int(0, 3) });
        break;
      }
      case "Potential_Duplicate":
        sides.addBank(base);
        sides.addBank(base);
        sides.addLedger({ ...base, description: `Invoice ${tag}` });
        break;
      case "Ambiguous_Match":
        sides.addBank({ ...base, reference: `TRX-${tag}-A` });
        sides.addLedger({ ...base, day: day + 1, reference: `DOC-${tag}-B`, description: `Invoice ${tag} first` });
        sides.addLedger({ ...base, day: day - 1, reference: `DOC-${tag}-C`, description: `Invoice ${tag} second` });
        break;
      case "Reference_Collision": {
        sides.addBank(base);
        sides.addBank({ ...base, minor: signed(rng, caseAmount(rng, caseNo, 4)), day: day + 2, description: `Second payment ${tag}` });
        sides.addLedger({ ...base, description: `Invoice ${tag}` });
        break;
      }
      case "Possible_Bank_Fee": {
        const fee = -(BigInt(rng.int(100, 400)) * 10_000n + BigInt(caseNo));
        sides.addBank({ currency, minor: fee, day, reference: "", description: rng.bool() ? "Bank fee monthly" : "Comisión manejo cuenta" });
        break;
      }
      case "Unmatched_Bank":
        sides.addBank(base);
        break;
      case "Unmatched_Ledger":
        sides.addLedger({ ...base, description: `Invoice ${tag}` });
        break;
      case "Currency_Mismatch":
        sides.addBank({ ...base, currency: "COP" });
        sides.addLedger({ ...base, currency: "USD", description: `Invoice ${tag}` });
        break;
      default:
        throw new Error(`unknown case kind ${kind}`);
    }
  }
  return sides.build();
}

// ---------------------------------------------------------------- Repeated_References

function buildRepeatedReferences(seed) {
  const rng = new SeededRandom(seed);
  const sides = new Sides();
  const refsOf = (currency) => Array.from({ length: 10 }, (_, i) => `${currency}-REF-${String(i + 1).padStart(2, "0")}`);
  const refs = { COP: refsOf("COP"), USD: refsOf("USD") };
  const bankFields = [];
  for (let i = 0; i < MOVEMENTS_PER_SIDE; i += 1) {
    const currency = rng.int(0, 9) < 8 ? "COP" : "USD";
    const magnitude = BigInt(rng.int(1_000, 9_000_000)) * 100n + BigInt(rng.int(0, 99));
    const fields = {
      currency,
      minor: signed(rng, magnitude),
      day: rng.int(0, DAYS - 1),
      reference: rng.pick(refs[currency]),
      description: `Transfer DEMO-CLI-${String(rng.int(1, 400)).padStart(3, "0")}`,
    };
    bankFields.push(fields);
    sides.addBank(fields);
  }
  for (let i = 0; i < MOVEMENTS_PER_SIDE; i += 1) {
    const echo = bankFields[i];
    const roll = rng.int(0, 99);
    if (roll < 75) {
      sides.addLedger({ ...echo, day: echo.day + rng.int(-3, 3), reference: rng.int(0, 3) === 0 ? rng.pick(refs[echo.currency]) : echo.reference });
    } else if (roll < 85) {
      const delta = BigInt(rng.int(1, 400));
      sides.addLedger({ ...echo, minor: echo.minor < 0n ? echo.minor - delta : echo.minor + delta, day: echo.day + rng.int(0, 3) });
    } else {
      const currency = rng.int(0, 9) < 8 ? "COP" : "USD";
      sides.addLedger({
        currency,
        minor: signed(rng, BigInt(rng.int(1_000, 9_000_000)) * 100n + BigInt(rng.int(0, 99))),
        day: rng.int(0, DAYS - 1),
        reference: rng.pick(refs[currency]),
        description: `Ledger entry ${String(i)}`,
      });
    }
  }
  return sides.build();
}

// ---------------------------------------------------------------- Identical_Amounts

const IDENTICAL_AMOUNT = 25_000_000n; // COP 250,000.00, inflow

function buildIdenticalAmounts(seed) {
  const rng = new SeededRandom(seed);
  const sides = new Sides();
  const bankFields = [];
  for (let i = 0; i < MOVEMENTS_PER_SIDE; i += 1) {
    const fields = {
      currency: "COP",
      minor: IDENTICAL_AMOUNT,
      day: rng.int(0, DAYS - 1),
      reference: `IA-B-${String(i).padStart(5, "0")}`,
      description: `Collection DEMO-CLI-${String(i).padStart(5, "0")}`,
    };
    bankFields.push(fields);
    sides.addBank(fields);
  }
  for (let i = 0; i < MOVEMENTS_PER_SIDE; i += 1) {
    const echo = bankFields[i];
    if (rng.bool()) {
      sides.addLedger({ ...echo, day: echo.day + rng.int(-3, 3), description: `Receipt ${String(i)}` });
    } else {
      sides.addLedger({
        currency: "COP",
        minor: IDENTICAL_AMOUNT,
        day: rng.int(0, DAYS - 1),
        reference: `IA-L-${String(i).padStart(5, "0")}`,
        description: `Receipt ${String(i)}`,
      });
    }
  }
  return sides.build();
}

// ---------------------------------------------------------------- Large_Ambiguity

const GROUP_SIZE = 50;

function buildLargeAmbiguity(seed) {
  const rng = new SeededRandom(seed);
  const sides = new Sides();
  const groups = MOVEMENTS_PER_SIDE / GROUP_SIZE;
  for (let g = 0; g < groups; g += 1) {
    // Unique amount per group (group number in the last digits), alternating Direction.
    const magnitude = BigInt(rng.int(1_000, 90_000)) * 100_000n + BigInt(g) * 10n;
    const minor = g % 2 === 0 ? magnitude : -magnitude;
    const day = rng.int(0, DAYS - 1);
    const reference = g % 2 === 0 ? `GRP-${String(g).padStart(3, "0")}` : "";
    for (let j = 0; j < GROUP_SIZE; j += 1) {
      const member = `${String(g).padStart(3, "0")}-${String(j).padStart(2, "0")}`;
      sides.addBank({ currency: "COP", minor, day, reference, description: `Batch payment ${member}` });
      sides.addLedger({ currency: "COP", minor, day, reference, description: `Batch invoice ${member}` });
    }
  }
  return sides.build();
}

// ---------------------------------------------------------------- entry

const BUILDERS = Object.freeze({
  Typical: buildTypical,
  Repeated_References: buildRepeatedReferences,
  Identical_Amounts: buildIdenticalAmounts,
  Large_Ambiguity: buildLargeAmbiguity,
});

/** Seed of one scenario: the run seed offset by the scenario position, kept in 0..2^32-1. */
export function scenarioSeed(name, seed) {
  const index = SCENARIO_NAMES.indexOf(name);
  if (index === -1) throw new Error(`unknown scenario ${name}`);
  return (seed + index) >>> 0;
}

/** `{ bank, ledger }` for scenario `name` and run seed `seed`. */
export function buildScenario(name, seed) {
  const builder = BUILDERS[name];
  if (builder === undefined) throw new Error(`unknown scenario ${name}`);
  return builder(scenarioSeed(name, seed));
}
