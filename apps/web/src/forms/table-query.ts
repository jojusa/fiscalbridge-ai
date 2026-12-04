import { validate, type ValidationIssue } from "@fiscalbridge/financial-contracts";
import type { z } from "zod";

/*
 * URL search parameters of the result screens (Requirements 11.6, 17.2, 3.6).
 *
 * The dashboard, reconciled, pending and anomaly screens keep their table
 * state (search, filters, sort, page) in the URL, so a filtered view can be
 * bookmarked, works without client JavaScript (plain GET forms and links) and
 * goes back and forward with the browser history.
 *
 * Conversion mirrors the HTTP_API query parsing (`src/server/api/request.ts`):
 *   - empty values count as absent, so a GET form can submit blank fields;
 *   - list fields accept repeated keys and comma-separated values;
 *   - integer fields (`page`) are converted from plain digit strings only;
 *     anything else is passed through so the schema reports it;
 *   - a repeated text field is passed as an array, which the schema rejects.
 * Unlike the API, parameters a table does not know are ignored rather than
 * rejected: one screen can hold several tables (for example `page` for the
 * movement table and `matchPage` for the match list of /reconciled).
 *
 * Validation uses the Application_Layer query schemas, the same ones the use
 * cases apply. A failure gives issues with paths `query.<param>` for the
 * inline error summary; the screen does not crash.
 *
 * Nothing here touches amounts beyond passing the amount bound text through.
 */

/** `searchParams` of a Next.js page. */
export type RawSearchParams = Readonly<Record<string, string | readonly string[] | undefined>>;

export type ParamKind = "text" | "list" | "integer";

/** One URL parameter of a table and the schema key it feeds. */
export interface ParamField {
  readonly param: string;
  readonly key: string;
  readonly kind: ParamKind;
}

/** Current non-empty values per URL parameter (lists split), for form defaults and links. */
export type ParamValues = Readonly<Record<string, readonly string[]>>;

const DIGITS = /^[0-9]{1,7}$/;

function rawValues(raw: RawSearchParams, param: string): string[] {
  const value = Object.hasOwn(raw, param) ? raw[param] : undefined;
  if (value === undefined) return [];
  return (typeof value === "string" ? [value] : [...value]).filter((item) => item !== "");
}

/** Non-empty values of every field of `fields`, with list values split on commas and trimmed. */
export function paramValues(raw: RawSearchParams, fields: readonly ParamField[]): ParamValues {
  const values: Record<string, readonly string[]> = {};
  for (const field of fields) {
    const items = rawValues(raw, field.param);
    const normalized =
      field.kind === "list" ? items.flatMap((item) => item.split(",")).map((item) => item.trim()).filter((item) => item !== "") : items;
    if (normalized.length > 0) values[field.param] = normalized;
  }
  return Object.freeze(values);
}

/** Schema input object (keyed by schema key) from the URL values. */
export function queryInput(values: ParamValues, fields: readonly ParamField[]): Record<string, unknown> {
  const entries: [string, unknown][] = [];
  for (const field of fields) {
    const items = Object.hasOwn(values, field.param) ? values[field.param] : undefined;
    if (items === undefined || items.length === 0) continue;
    if (field.kind === "list") {
      entries.push([field.key, [...items]]);
    } else if (items.length > 1) {
      entries.push([field.key, [...items]]);
    } else {
      const value = items[0] ?? "";
      // A bounded digit string becomes a page number (never an amount).
      entries.push([field.key, field.kind === "integer" && DIGITS.test(value) ? Number(value) : value]);
    }
  }
  return Object.fromEntries(entries);
}

export type TableQuery<S extends z.ZodType> =
  | { readonly ok: true; readonly values: ParamValues; readonly input: z.input<S>; readonly parsed: z.output<S> }
  | { readonly ok: false; readonly values: ParamValues; readonly issues: readonly ValidationIssue[] };

/**
 * Reads and validates the table parameters of a page. Issue paths name the URL
 * parameter (`query.page`, `query.matchPage`, `query.dateTo`).
 */
export function parseTableQuery<S extends z.ZodType>(schema: S, raw: RawSearchParams, fields: readonly ParamField[]): TableQuery<S> {
  const values = paramValues(raw, fields);
  const input = queryInput(values, fields);
  const checked = validate(schema, input);
  if (checked.ok) return { ok: true, values, input: input as z.input<S>, parsed: checked.value };
  const paramOf = new Map(fields.map((field) => [field.key, field.param]));
  const issues = checked.issues.map((issue) => {
    const [first = "", ...rest] = issue.path === "" ? [] : issue.path.split(".");
    const param = paramOf.get(first) ?? first;
    return { ...issue, path: ["query", param, ...rest].filter((part) => part !== "").join(".") };
  });
  return { ok: false, values, issues };
}

/** Overrides for `tableHref`: a value replaces the parameter, `undefined` removes it. */
export type ParamOverrides = Readonly<Record<string, string | readonly string[] | undefined>>;

/**
 * Same-origin link to `basePath` with `values` plus `overrides`. Lists are
 * joined with commas; empty values are dropped. Parameter order is stable
 * (the order of `values`, then new overrides), so links are deterministic.
 */
export function tableHref(basePath: string, values: ParamValues, overrides: ParamOverrides = {}): string {
  const merged = new Map<string, readonly string[]>();
  for (const [param, items] of Object.entries(values)) merged.set(param, items);
  for (const [param, value] of Object.entries(overrides)) {
    if (value === undefined) merged.delete(param);
    else merged.set(param, typeof value === "string" ? [value] : value);
  }
  const search = new URLSearchParams();
  for (const [param, items] of merged) {
    const kept = items.filter((item) => item !== "");
    if (kept.length > 0) search.set(param, kept.join(","));
  }
  const text = search.toString();
  return text === "" ? basePath : `${basePath}?${text}`;
}

/** Values of `values` for parameters outside `fields` (hidden inputs that keep another table's state). */
export function valuesOutside(values: ParamValues, fields: readonly ParamField[]): ParamValues {
  const own = new Set(fields.map((field) => field.param));
  return Object.freeze(Object.fromEntries(Object.entries(values).filter(([param]) => !own.has(param))));
}

/** Next sort state when a column header is activated: same column toggles, another column starts ascending. */
export function nextSort(
  current: { readonly sortBy: string; readonly sortDirection: "asc" | "desc" },
  column: string,
): { readonly sortBy: string; readonly sortDirection: "asc" | "desc" } {
  if (current.sortBy !== column) return { sortBy: column, sortDirection: "asc" };
  return { sortBy: column, sortDirection: current.sortDirection === "asc" ? "desc" : "asc" };
}

// ---------------------------------------------------------------- table parameter sets

const text = (param: string): ParamField => ({ param, key: param, kind: "text" });
const list = (param: string): ParamField => ({ param, key: param, kind: "list" });

/** Movement table without the status filter (pending movements screen, `PendingMovementQuerySchema`). */
export const PENDING_MOVEMENT_FIELDS: readonly ParamField[] = Object.freeze([
  text("search"),
  list("anomalyTypes"),
  text("source"),
  text("direction"),
  text("currency"),
  text("dateFrom"),
  text("dateTo"),
  text("amountMin"),
  text("amountMax"),
  text("sortBy"),
  text("sortDirection"),
  { param: "page", key: "page", kind: "integer" },
]);

/** Full movement table (`MovementQuerySchema`). */
export const MOVEMENT_FIELDS: readonly ParamField[] = Object.freeze([list("statuses"), ...PENDING_MOVEMENT_FIELDS]);

/** Match list of the reconciled screen (`MatchQuerySchema`); its page is `matchPage` next to the movement table. */
export const RECONCILED_MATCH_FIELDS: readonly ParamField[] = Object.freeze([{ param: "matchPage", key: "page", kind: "integer" }]);

/** Anomaly center (`AnomalyQuerySchema`). */
export const ANOMALY_FIELDS: readonly ParamField[] = Object.freeze([list("types"), { param: "page", key: "page", kind: "integer" }]);
