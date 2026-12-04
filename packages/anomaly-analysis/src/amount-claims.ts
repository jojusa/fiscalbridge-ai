import { parseDecimalString, type Money, type Scale } from "@fiscalbridge/financial-contracts";

/*
 * Monetary-token scanner of the Explanation validator (Requirement 10.15).
 *
 * Requirement 10.15 defines a monetary amount as a numeric token immediately
 * preceded or followed, ignoring spaces, by a Currency_Code or a currency
 * symbol. This module makes that definition precise. All work is linear in the
 * text length; amounts are compared as bigint Minor_Units, never as `number`.
 *
 * 1. Words. The text is split on whitespace. Each word loses its leading
 *    punctuation `( [ { " ' « “ ‘ ¿ ¡` and trailing punctuation
 *    `) ] } " ' » ” ’ . , ; : ! ? …`; what remains is the core.
 * 2. Exempt cores. A core equal to a Movement_ID, candidate Movement_ID,
 *    Account_Scope_ID or Normalized_Reference of the Evidence is an identifier
 *    and never a number, so a reference such as `COP2024` is not read as an amount.
 * 3. Indicators. A Currency_Code is three uppercase ASCII letters that are an
 *    active ISO 4217 code or a currency of the Evidence; lowercase words are
 *    ordinary words (`all 3`, `top 5`). A currency symbol is one of
 *    CURRENCY_SYMBOLS, optionally preceded by up to three uppercase letters
 *    (`US$`, `R$`); each symbol stands for the currencies listed for it.
 * 4. Numbers. A core of the form [sign][indicator][sign]digits[indicator]
 *    where digits is `[0-9][0-9.,]*` is a number word; the sign is `-`, `+`
 *    or `−` (U+2212). A core with letters glued to digits that are not an
 *    indicator (`INV1001`, `R4`, `P1`) is an identifier, not a number. Dates
 *    (`2026-03-15`) and dashed IDs (`DEMO-ACC-001`, `BANK-R4-B`) do not have
 *    this form and are never numbers.
 * 5. Monetary tokens. A number word is monetary when it carries an indicator
 *    itself (`USD5.00`, `$5`, `5€`) or when the previous or next word is an
 *    indicator with only whitespace between them (`COP 2.50`, `2.50 COP`).
 *    Punctuation between the two (`in USD. 3 movements`) breaks adjacency. A
 *    number word without an adjacent indicator (`3 days`, `25 candidates`) is
 *    not monetary; Date_Difference_Days and counts are checked as verified facts.
 * 6. Number grammar. The digits must be `\d+`, `\d+\.\d+` or
 *    `\d{1,3}(,\d{3})+(\.\d+)?` (comma grouping, point decimal). Any other
 *    shape (`1.234,56`, `1,23`) cannot be shown equal to an Evidence amount and
 *    makes the token unsupported.
 * 7. Support. A monetary token is supported when, for every indicator it
 *    carries, some supported amount (a Signed_Amount, its absolute value or the
 *    Amount_Difference of the Evidence) has a currency the indicator stands for
 *    and the same value at that currency's Scale. Trailing fractional zeros
 *    beyond the Scale do not change the value (`2.500` equals COP 2.50); more
 *    significant fractional digits than the Scale never match.
 */

/** Currency symbols recognised as indicators and the currencies each may denote. */
export const CURRENCY_SYMBOLS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  $: ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "COP", "ARS", "CLP", "UYU", "BRL"],
  "＄": ["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "COP", "ARS", "CLP", "UYU", "BRL"],
  "€": ["EUR"],
  "£": ["GBP"],
  "¥": ["JPY", "CNY"],
  "￥": ["JPY", "CNY"],
  "₩": ["KRW"],
  "₹": ["INR"],
  "₽": ["RUB"],
  "₺": ["TRY"],
  "₫": ["VND"],
  "₱": ["PHP"],
  "₪": ["ILS"],
  "₦": ["NGN"],
  "฿": ["THB"],
});

/** Active ISO 4217 alphabetic codes (including fund and precious-metal codes). */
const ISO_4217_CODES: ReadonlySet<string> = new Set(
  (
    "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD " +
    "CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP " +
    "GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW " +
    "KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD " +
    "NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE " +
    "SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED " +
    "VES VND VUV WST XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW ZWG ZWL"
  ).split(" "),
);

const LEADING_PUNCTUATION: ReadonlySet<string> = new Set(["(", "[", "{", '"', "'", "«", "“", "‘", "¿", "¡"]);
const TRAILING_PUNCTUATION: ReadonlySet<string> = new Set([")", "]", "}", '"', "'", "»", "”", "’", ".", ",", ";", ":", "!", "?", "…"]);

const SYMBOL_CLASS = "[$＄€£¥￥₩₹₽₺₫₱₪₦฿]";
// Disjoint character classes in fixed order: no nested quantifiers, no catastrophic backtracking.
const NUMBER_WORD = new RegExp(
  `^([-+\\u2212]?)(?:([A-Z]{3})|[A-Z]{0,3}(${SYMBOL_CLASS}))?([-+\\u2212]?)([0-9][0-9.,]*)(?:([A-Z]{3})|(${SYMBOL_CLASS}))?$`,
  "u",
);
const INDICATOR_WORD = new RegExp(`^(?:([A-Z]{3})|[A-Z]{0,3}(${SYMBOL_CLASS}))$`, "u");
const NUMBER_GRAMMAR = /^(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/;
const PLAIN_DECIMAL = /^([-+]?)(\d+(?:\.\d+)?)$/;

/** Currencies an indicator stands for. */
type Indicator = readonly string[];

/** One monetary token found in a text. */
export interface MonetaryToken {
  /** The word core as written, for diagnostics in tests. */
  readonly text: string;
  readonly negative: boolean;
  /** Digits with grouping and decimal separators as written. */
  readonly digits: string;
  /** Currencies of each adjacent indicator. */
  readonly indicators: readonly Indicator[];
}

interface Word {
  readonly core: string;
  readonly cutLeading: boolean;
  readonly cutTrailing: boolean;
}

type Classified =
  | { readonly kind: "other" }
  | { readonly kind: "indicator"; readonly indicator: Indicator }
  | { readonly kind: "number"; readonly word: string; readonly negative: boolean; readonly digits: string; readonly indicators: Indicator[]; readonly signs: number };

function splitWords(text: string): Word[] {
  const words: Word[] = [];
  for (const raw of text.split(/\s+/u)) {
    if (raw === "") continue;
    const chars = Array.from(raw);
    let start = 0;
    let end = chars.length;
    while (start < end && LEADING_PUNCTUATION.has(chars[start] ?? "")) start++;
    while (end > start && TRAILING_PUNCTUATION.has(chars[end - 1] ?? "")) end--;
    words.push({ core: chars.slice(start, end).join(""), cutLeading: start > 0, cutTrailing: end < chars.length });
  }
  return words;
}

/** Scanner configuration derived from one Anomaly's Evidence. */
export interface AmountContext {
  /** Cores that are identifiers of the Evidence, never numbers. */
  readonly exemptWords: ReadonlySet<string>;
  /** Currency codes recognised in addition to ISO 4217 (currencies of the Evidence). */
  readonly extraCodes: ReadonlySet<string>;
}

function isCode(code: string, context: AmountContext): boolean {
  return ISO_4217_CODES.has(code) || context.extraCodes.has(code);
}

function symbolIndicator(symbol: string): Indicator {
  return CURRENCY_SYMBOLS[symbol] ?? [];
}

function classify(core: string, context: AmountContext): Classified {
  if (core === "" || context.exemptWords.has(core)) return { kind: "other" };
  const number = NUMBER_WORD.exec(core);
  if (number !== null) {
    const [, leadSign = "", prefixCode, prefixSymbol, midSign = "", digits = "", suffixCode, suffixSymbol] = number;
    const indicators: Indicator[] = [];
    if (prefixCode !== undefined) {
      if (!isCode(prefixCode, context)) return { kind: "other" }; // letters glued to digits: an identifier such as INV1001
      indicators.push([prefixCode]);
    }
    if (prefixSymbol !== undefined) indicators.push(symbolIndicator(prefixSymbol));
    if (suffixCode !== undefined) {
      if (!isCode(suffixCode, context)) return { kind: "other" };
      indicators.push([suffixCode]);
    }
    if (suffixSymbol !== undefined) indicators.push(symbolIndicator(suffixSymbol));
    const signs = (leadSign === "" ? 0 : 1) + (midSign === "" ? 0 : 1);
    const sign = leadSign === "" ? midSign : leadSign;
    return { kind: "number", word: core, negative: sign === "-" || sign === "\u2212", digits, indicators, signs };
  }
  const indicator = INDICATOR_WORD.exec(core);
  if (indicator !== null) {
    const [, code, symbol] = indicator;
    if (code !== undefined) return isCode(code, context) ? { kind: "indicator", indicator: [code] } : { kind: "other" };
    if (symbol !== undefined) return { kind: "indicator", indicator: symbolIndicator(symbol) };
  }
  return { kind: "other" };
}

/** Every monetary token of `text` (rules 1-5 above). */
export function findMonetaryTokens(text: string, context: AmountContext): MonetaryToken[] {
  const words = splitWords(text);
  const classified = words.map((w) => classify(w.core, context));
  const tokens: MonetaryToken[] = [];
  classified.forEach((entry, i) => {
    if (entry.kind !== "number") return;
    const word = words[i];
    if (word === undefined) return;
    const indicators = [...entry.indicators];
    const prev = classified[i - 1];
    const prevWord = words[i - 1];
    if (prev?.kind === "indicator" && prevWord !== undefined && !prevWord.cutTrailing && !word.cutLeading) indicators.push(prev.indicator);
    const next = classified[i + 1];
    const nextWord = words[i + 1];
    if (next?.kind === "indicator" && nextWord !== undefined && !word.cutTrailing && !nextWord.cutLeading) indicators.push(next.indicator);
    if (indicators.length === 0) return;
    // Two signs (`-USD-5`) make the digits malformed; an empty digit string never matches.
    tokens.push({ text: entry.word, negative: entry.negative, digits: entry.signs > 1 ? "" : entry.digits, indicators });
  });
  return tokens;
}

/**
 * Minor_Units of a decimal number at `scale`, or `undefined` when the number
 * has more significant fractional digits than the Scale or breaks the grammar.
 * `digits` may use comma grouping (rule 6).
 */
export function decimalAtScale(negative: boolean, digits: string, scale: Scale): bigint | undefined {
  if (!NUMBER_GRAMMAR.test(digits)) return undefined;
  const [integerPart = "", fractionPart = ""] = digits.replace(/,/g, "").split(".");
  let fraction = fractionPart;
  while (fraction.length > scale && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  if (fraction.length > scale) return undefined;
  const text = `${negative ? "-" : ""}${integerPart}${fraction === "" ? "" : `.${fraction}`}`;
  const parsed = parseDecimalString(text, scale);
  return parsed.ok ? parsed.value : undefined;
}

/**
 * True when `claim` (a plain decimal string such as `"2.50"` or `"-15000"`)
 * has the same value as `amount`. Used for amount-valued verified facts.
 */
export function decimalEquals(claim: string, amount: Money): boolean {
  const match = PLAIN_DECIMAL.exec(claim);
  if (match === null) return false;
  const [, sign = "", digits = ""] = match;
  return decimalAtScale(sign === "-", digits, amount.scale) === amount.minorUnits;
}

/** True when the token equals a supported amount for every indicator it carries (rule 7). */
export function isSupportedToken(token: MonetaryToken, supported: readonly Money[]): boolean {
  if (token.digits === "") return false;
  return token.indicators.every((currencies) =>
    supported.some(
      (amount) => currencies.includes(amount.currency) && decimalAtScale(token.negative, token.digits, amount.scale) === amount.minorUnits,
    ),
  );
}
