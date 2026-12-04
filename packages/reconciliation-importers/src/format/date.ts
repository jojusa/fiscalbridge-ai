import { err, isRealCalendarDay, ok, type FormatProfile, type Result } from "@fiscalbridge/financial-contracts";

/**
 * Format_Profile-aware date parsing (Requirement 5.4).
 *
 * The cell is trimmed and must match the configured date format exactly:
 * - `YYYY-MM-DD`: `2026-02-28`
 * - `DD/MM/YYYY`: `28/02/2026`
 * - `MM/DD/YYYY`: `02/28/2026`
 *
 * Day and month always have two ASCII digits and the year four, so `1/2/2026`,
 * `2026-2-28` and a date in a format other than the configured one are
 * `DATE_INVALID`. The day must exist in the Gregorian calendar (years 1–9999):
 * `30/02/2026` and `29/02/2026` are `DATE_INVALID`, `29/02/2028` is accepted.
 * The result is the calendar date as a `YYYY-MM-DD` string (Requirement 3.5).
 * No `Date` object is involved, so there is no time-zone shift. Never throws.
 */

export type DateFormat = FormatProfile["dateFormat"];

export type DateErrorCode = "DATE_INVALID";

const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

/** Value of a run of ASCII digits, or -1 when a character is not a digit. */
function digitsValue(text: string, start: number, length: number): number {
  let value = 0;
  for (let i = start; i < start + length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < DIGIT_0 || code > DIGIT_9) return -1;
    value = value * 10 + (code - DIGIT_0);
  }
  return value;
}

interface Layout {
  readonly separator: string;
  readonly separatorAt: readonly [number, number];
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Start offsets of each part in a 10-character date text. */
const LAYOUTS: Readonly<Record<DateFormat, Layout>> = Object.freeze({
  "YYYY-MM-DD": { separator: "-", separatorAt: [4, 7], year: 0, month: 5, day: 8 },
  "DD/MM/YYYY": { separator: "/", separatorAt: [2, 5], year: 6, month: 3, day: 0 },
  "MM/DD/YYYY": { separator: "/", separatorAt: [2, 5], year: 6, month: 0, day: 3 },
});

/** Parses a date cell in the configured format into a `YYYY-MM-DD` string, or `DATE_INVALID`. */
export function parseDate(text: string, format: DateFormat): Result<string, DateErrorCode> {
  const layout = LAYOUTS[format];
  const trimmed = text.trim();
  if (trimmed.length !== 10) return err("DATE_INVALID");
  if (trimmed[layout.separatorAt[0]] !== layout.separator || trimmed[layout.separatorAt[1]] !== layout.separator) {
    return err("DATE_INVALID");
  }
  const year = digitsValue(trimmed, layout.year, 4);
  const month = digitsValue(trimmed, layout.month, 2);
  const day = digitsValue(trimmed, layout.day, 2);
  if (year < 0 || month < 0 || day < 0 || !isRealCalendarDay(year, month, day)) return err("DATE_INVALID");
  const yyyy = trimmed.slice(layout.year, layout.year + 4);
  const mm = trimmed.slice(layout.month, layout.month + 2);
  const dd = trimmed.slice(layout.day, layout.day + 2);
  return ok(`${yyyy}-${mm}-${dd}`);
}
