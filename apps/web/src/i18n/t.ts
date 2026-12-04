// Message catalog access (Requirement 11.9). Every user-visible string comes from
// a catalog keyed by message ID; English is the only P0 locale.
//
// `t()` returns plain text. React escapes it on render, and interpolation never
// produces markup: parameters are inserted as text in one pass, and a parameter
// value that itself contains `{name}` is not expanded again.

import en from "./en.json";

export type MessageKey = keyof typeof en;

export const SUPPORTED_LOCALES = ["en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

const CATALOGS: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = { en };

/**
 * Interpolation values. Amounts must arrive already formatted as strings
 * (see `src/format/amount.ts`); numbers are meant for counts only.
 */
export type MessageParams = Readonly<Record<string, string | number>>;

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

/** Returns the message for `key`, with `{name}` placeholders replaced by `params`. Unknown placeholders stay as written. */
export function t(key: MessageKey, params?: MessageParams, locale: Locale = DEFAULT_LOCALE): string {
  const template = CATALOGS[locale][key];
  if (params === undefined) {
    return template;
  }
  return template.replace(PLACEHOLDER, (placeholder, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? placeholder : String(value);
  });
}

/** True when `key` names a message of the catalog. */
export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(CATALOGS[DEFAULT_LOCALE], key);
}

/**
 * Message for a stable error, warning or fallback code (for example `VERSION_CONFLICT`).
 * Codes without a catalog entry get the generic message, which names the code.
 */
export function codeMessage(code: string, locale: Locale = DEFAULT_LOCALE): string {
  const key = `code.${code}`;
  return isMessageKey(key) ? t(key, undefined, locale) : t("code.UNKNOWN", { code }, locale);
}
