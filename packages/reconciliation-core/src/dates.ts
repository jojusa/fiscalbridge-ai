import { err, isCalendarDate, ok, type Result } from "@fiscalbridge/financial-contracts";

/** Error code for a date that is not a real `YYYY-MM-DD` calendar day. */
export type CalendarDayErrorCode = "DATE_INVALID";

/**
 * Days from 1970-01-01 to the given proleptic Gregorian date (negative before it).
 * Integer-only "days from civil" computation: no Date object, no clock, no time zone.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400; // 0..399
  const shiftedMonth = (month + 9) % 12; // March = 0 ... February = 11
  const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + day - 1; // 0..365
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/**
 * Calendar day number of a `YYYY-MM-DD` date (days since 1970-01-01).
 * `DATE_INVALID` when the text is not a real calendar day (for example `2026-02-30`).
 */
export function calendarDayNumber(date: string): Result<number, CalendarDayErrorCode> {
  if (!isCalendarDate(date)) return err("DATE_INVALID");
  const year = Number.parseInt(date.slice(0, 4), 10);
  const month = Number.parseInt(date.slice(5, 7), 10);
  const day = Number.parseInt(date.slice(8, 10), 10);
  return ok(daysFromCivil(year, month, day));
}

/**
 * Date_Difference_Days: bank movement date minus ledger movement date, in
 * calendar days (Glossary). Positive when the bank date is later.
 * `DATE_INVALID` when either date is not a real `YYYY-MM-DD` calendar day.
 */
export function daysBetween(bankDate: string, ledgerDate: string): Result<number, CalendarDayErrorCode> {
  const bank = calendarDayNumber(bankDate);
  if (!bank.ok) return bank;
  const ledger = calendarDayNumber(ledgerDate);
  if (!ledger.ok) return ledger;
  return ok(bank.value - ledger.value);
}
