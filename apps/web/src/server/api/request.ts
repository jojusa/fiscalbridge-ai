import "server-only";

import { validate, type ValidationIssue } from "@fiscalbridge/financial-contracts";
import type { z } from "zod";
import { readJsonBody } from "../http/body";
import { errorResponse, validationErrorResponse } from "../http/errors";
import { apiError, type ApiContext } from "../http/handler";

/*
 * Input parsing for the HTTP_API route handlers (Requirements 3.6, 17.2).
 *
 * Path parameters, query strings and bodies are validated with Contracts or
 * Application_Layer Zod schemas before any use case runs. A failure is a 400
 * VALIDATION_FAILED response whose issues carry the stable issue code and a
 * field path prefixed with where the field came from:
 *
 *   path.runId, query.page, body.reason, body.ruleConfig.dateToleranceDays
 *
 * Query strings (all values are text):
 *   - empty values (`search=`) count as absent, so HTML forms can submit
 *     blank fields;
 *   - list fields accept repeated keys and comma-separated values
 *     (`statuses=Pending_Review,Unmatched`);
 *   - integer fields (`page`) are converted from plain digit strings; any
 *     other text is passed through unchanged so the schema reports it;
 *   - a repeated non-list key is passed as an array, which the schema rejects;
 *   - keys the schema does not know are rejected (strict schemas).
 */

/** A parsed input, or the 400 response to send instead. */
export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly response: Response };

/** Issues with `prefix` prepended to each field path. */
export function prefixIssues(prefix: string, issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.map((issue) => ({ ...issue, path: issue.path === "" ? prefix : `${prefix}.${issue.path}` }));
}

/** Validates `input` with `schema`; issues are reported under `prefix`. */
export function parseWith<S extends z.ZodType>(schema: S, input: unknown, prefix: string): Parsed<z.output<S>> {
  const checked = validate(schema, input);
  return checked.ok ? { ok: true, value: checked.value } : { ok: false, response: validationErrorResponse(prefixIssues(prefix, checked.issues)) };
}

export interface QueryShape {
  /** Keys whose value is a list. */
  readonly lists?: readonly string[];
  /** Keys whose value is a positive integer. */
  readonly integers?: readonly string[];
}

const DIGITS = /^[0-9]{1,7}$/;

/** The URL query string as a plain object for schema validation (see the module notes). */
export function queryObject(request: Request, shape: QueryShape = {}): Record<string, unknown> {
  const lists = new Set(shape.lists ?? []);
  const integers = new Set(shape.integers ?? []);
  const grouped = new Map<string, string[]>();
  for (const [key, value] of new URL(request.url).searchParams) {
    if (value === "") continue;
    const values = grouped.get(key);
    if (values === undefined) grouped.set(key, [value]);
    else values.push(value);
  }
  const entries: [string, unknown][] = [];
  for (const [key, values] of grouped) {
    if (lists.has(key)) {
      entries.push([key, values.flatMap((value) => value.split(",")).map((item) => item.trim()).filter((item) => item !== "")]);
    } else if (values.length > 1) {
      entries.push([key, values]);
    } else {
      const value = values[0] ?? "";
      entries.push([key, integers.has(key) && DIGITS.test(value) ? Number(value) : value]);
    }
  }
  // `Object.fromEntries` defines own properties, so a `__proto__` key stays a
  // reported key instead of replacing the prototype.
  return Object.fromEntries(entries);
}

/** Validates the query string with `schema` (issues under `query`). */
export function parseQuery<S extends z.ZodType>(request: Request, schema: S, shape: QueryShape = {}): Parsed<z.output<S>> {
  return parseWith(schema, queryObject(request, shape), "query");
}

/** Reads an `application/json` body and validates it with `schema` (issues under `body`). */
export async function parseJsonBody<S extends z.ZodType>(request: Request, schema: S): Promise<Parsed<z.output<S>>> {
  const body = await readJsonBody(request);
  if (!body.ok) return { ok: false, response: errorResponse(body.error) };
  return parseWith(schema, body.value, "body");
}

/** Error response for a use case error code; unmapped codes are logged and answer 500. */
export function useCaseError(context: Pick<ApiContext<unknown>, "container" | "actor">, code: string): Response {
  return apiError(code, context.container.logger, context.actor);
}

/** 500 for a server-side invariant failure, logging only the code. */
export function internalError(context: Pick<ApiContext<unknown>, "container" | "actor">, code: string): Response {
  context.container.logger.log({ level: "error", action: "api_request", code, actor: context.actor });
  return errorResponse("INTERNAL_ERROR");
}
