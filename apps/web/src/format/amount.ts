// Display formatting for amounts (Requirements 4.9, 11.9).
//
// Input is the canonical decimal string produced by `formatMinorUnits` /
// `formatMoney` from bigint minor units (for example "-1234567.89"). This module
// only inserts the locale's grouping, decimal and minus symbols into that string.
// It never converts an amount to a JavaScript number: no Number(), parseFloat or
// toFixed (checked by `npm run dep:check`), and Intl is used only to read the
// locale's separator symbols, never to format an amount.
//
// Limits: digits stay ASCII and integer digits are grouped in threes, which is
// correct for the P0 locale `en`. Locales with other digit systems or grouping
// sizes (for example en-IN) would need a dedicated rule before being added.

import { formatMoney, type Money } from "@fiscalbridge/financial-contracts";
import { DEFAULT_LOCALE, type Locale } from "../i18n/t";

const CANONICAL_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

export interface AmountDisplayOptions {
  readonly locale?: Locale;
}

interface LocaleSymbols {
  readonly group: string;
  readonly decimal: string;
  readonly minus: string;
}

// Bounded by the Locale union (one entry per supported locale).
const symbolsCache = new Map<Locale, LocaleSymbols>();

function localeSymbols(locale: Locale): LocaleSymbols {
  const cached = symbolsCache.get(locale);
  if (cached !== undefined) {
    return cached;
  }
  // A string literal sample: Intl reads it as an exact decimal; it is not an amount.
  const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts("-1000000.5");
  const symbol = (type: Intl.NumberFormatPartTypes, fallback: string): string =>
    parts.find((part) => part.type === type)?.value ?? fallback;
  const symbols: LocaleSymbols = {
    group: symbol("group", ","),
    decimal: symbol("decimal", "."),
    minus: symbol("minusSign", "-"),
  };
  symbolsCache.set(locale, symbols);
  return symbols;
}

/** Groups an ASCII digit string in threes from the right: "1234567" → ["1", "234", "567"]. */
function groupDigits(digits: string): string[] {
  const groups: string[] = [];
  const firstLength = digits.length % 3 === 0 ? 3 : digits.length % 3;
  groups.push(digits.slice(0, firstLength));
  for (let start = firstLength; start < digits.length; start += 3) {
    groups.push(digits.slice(start, start + 3));
  }
  return groups;
}

/**
 * Formats a canonical decimal string for display, for example
 * `formatAmountForDisplay("-1234567.89") === "-1,234,567.89"` in `en`.
 * Fraction digits are kept exactly as given (the string already has the currency Scale).
 *
 * Throws a TypeError when `decimal` is not a canonical decimal string: that is a
 * programming error (amounts must come from `formatMinorUnits`), not user input.
 */
export function formatAmountForDisplay(decimal: string, options: AmountDisplayOptions = {}): string {
  const match = CANONICAL_DECIMAL.exec(decimal);
  if (match === null) {
    throw new TypeError("formatAmountForDisplay expects a decimal string from formatMinorUnits");
  }
  const [, sign = "", integerDigits = "", fractionDigits] = match;
  const symbols = localeSymbols(options.locale ?? DEFAULT_LOCALE);
  const integerPart = groupDigits(integerDigits).join(symbols.group);
  const fractionPart = fractionDigits === undefined ? "" : `${symbols.decimal}${fractionDigits}`;
  const isZero = /^0+$/.test(integerDigits) && (fractionDigits === undefined || /^0+$/.test(fractionDigits));
  const minus = sign === "-" && !isZero ? symbols.minus : "";
  return `${minus}${integerPart}${fractionPart}`;
}

/** Formats a Money value at its own Scale for display (currency code is rendered separately). */
export function formatMoneyForDisplay(money: Money, options: AmountDisplayOptions = {}): string {
  return formatAmountForDisplay(formatMoney(money), options);
}
