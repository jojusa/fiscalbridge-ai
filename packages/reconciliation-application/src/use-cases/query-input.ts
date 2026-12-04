/**
 * Query parameters of the result query use cases (Requirements 11.6, 17.2, 3.6).
 *
 * Zod schemas so the HTTP layer can validate a request with `validate` (field
 * paths and stable codes for the 400 response) and the OpenAPI generator can
 * emit them. The use cases validate again and answer `QUERY_INVALID`.
 *
 * Values arrive as JSON values (numbers for `page`, strings elsewhere); the
 * HTTP layer converts URL query strings before validating.
 *
 * Safety: the search text is bounded (`MAX_SEARCH_LENGTH`) and matched as a
 * plain case-insensitive substring, never compiled into a regular expression.
 * Amount bounds are decimal strings parsed with bigint at the currency's Scale,
 * so they require the currency filter (no comparison across currencies,
 * financial invariant 1).
 */
import {
  AnomalyTypeSchema,
  CalendarDateSchema,
  CurrencyCodeSchema,
  DirectionSchema,
  MatchRuleIdSchema,
  MatchStatusSchema,
  MovementSourceSchema,
  MovementStatusSchema,
} from "@fiscalbridge/financial-contracts";
import { z } from "zod";

/** Rows per page of every result table (Requirement 11.6). */
export const PAGE_SIZE = 50;
/** Longest accepted search text, in UTF-16 code units, after trimming. */
export const MAX_SEARCH_LENGTH = 100;
/** Highest accepted page number; far beyond any run (at most 10,000 movements). */
export const MAX_PAGE = 10_000;
/** Longest accepted amount bound text (a plain decimal string in major units). */
export const MAX_AMOUNT_BOUND_LENGTH = 40;

export const MOVEMENT_SORT_FIELDS = ["date", "amount", "movementId", "reference", "description", "status", "source"] as const;
export type MovementSortField = (typeof MOVEMENT_SORT_FIELDS)[number];
export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

function coded(code: string, text: string): string {
  return `${code}: ${text}`;
}

const PageSchema = z
  .int({ error: (issue) => (issue.input === undefined ? undefined : coded("PAGE_INVALID", "Page must be an integer")) })
  .min(1, { error: coded("PAGE_INVALID", "Page must be at least 1") })
  .max(MAX_PAGE, { error: coded("PAGE_INVALID", `Page must be at most ${String(MAX_PAGE)}`) });

const SearchSchema = z
  .string()
  .max(MAX_SEARCH_LENGTH * 2, { error: coded("SEARCH_TOO_LONG", "Search text is too long") })
  .transform((text) => text.trim())
  .refine((text) => text.length <= MAX_SEARCH_LENGTH, {
    error: coded("SEARCH_TOO_LONG", `Search text must be at most ${String(MAX_SEARCH_LENGTH)} characters`),
  });

/** Non-negative plain decimal in major units, e.g. `1500` or `1500.25`. */
const AmountBoundSchema = z
  .string()
  .max(MAX_AMOUNT_BOUND_LENGTH, { error: coded("AMOUNT_BOUND_INVALID", "Amount bound is too long") })
  .regex(/^\d+(?:\.\d+)?$/, { error: coded("AMOUNT_BOUND_INVALID", "Amount bound must be a non-negative decimal such as 1500.25") });

function uniqueList<T extends z.ZodType>(item: T, max: number) {
  return z
    .array(item)
    .max(max)
    .refine((values) => new Set(values).size === values.length, { error: coded("DUPLICATE_VALUE", "Values must be unique") });
}

const movementFilterShape = {
  search: SearchSchema.optional(),
  anomalyTypes: uniqueList(AnomalyTypeSchema, 8).optional(),
  source: MovementSourceSchema.optional(),
  direction: DirectionSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  /** Inclusive lower bound of the movement date. */
  dateFrom: CalendarDateSchema.optional(),
  /** Inclusive upper bound of the movement date. */
  dateTo: CalendarDateSchema.optional(),
  /** Inclusive lower bound of the absolute Signed_Amount (Direction is filtered separately). */
  amountMin: AmountBoundSchema.optional(),
  /** Inclusive upper bound of the absolute Signed_Amount. */
  amountMax: AmountBoundSchema.optional(),
  sortBy: z.enum(MOVEMENT_SORT_FIELDS, { error: coded("SORT_INVALID", "Unknown sort field") }).default("date"),
  sortDirection: z.enum(SORT_DIRECTIONS, { error: coded("SORT_INVALID", "Sort direction must be asc or desc") }).default("asc"),
  page: PageSchema.default(1),
};

type MovementFilterShape = {
  readonly dateFrom?: string | undefined;
  readonly dateTo?: string | undefined;
  readonly amountMin?: string | undefined;
  readonly amountMax?: string | undefined;
  readonly currency?: string | undefined;
};

function checkRanges(query: MovementFilterShape, ctx: z.RefinementCtx): void {
  if (query.dateFrom !== undefined && query.dateTo !== undefined && query.dateFrom > query.dateTo) {
    ctx.addIssue({ code: "custom", path: ["dateTo"], message: coded("DATE_RANGE_INVALID", "dateTo must not be before dateFrom") });
  }
  if ((query.amountMin !== undefined || query.amountMax !== undefined) && query.currency === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["currency"],
      message: coded("AMOUNT_RANGE_CURRENCY_REQUIRED", "An amount range needs the currency filter"),
    });
  }
}

/** Movement table query (Requirement 11.6): search, filters, sorting, 50-row pages. */
export const MovementQuerySchema = z
  .strictObject({ ...movementFilterShape, statuses: uniqueList(MovementStatusSchema, 4).optional() })
  .superRefine(checkRanges);
export type MovementQuery = z.input<typeof MovementQuerySchema>;
export type ParsedMovementQuery = z.output<typeof MovementQuerySchema>;

/**
 * Pending movements query (Requirement 8.10): the movement table filters
 * without a status filter, because the screen always lists Pending_Review and
 * Unmatched movements.
 */
export const PendingMovementQuerySchema = z.strictObject(movementFilterShape).superRefine(checkRanges);
export type PendingMovementQuery = z.input<typeof PendingMovementQuerySchema>;

/** Match list query (reconciled transactions and manual review screens). */
export const MatchQuerySchema = z.strictObject({
  statuses: uniqueList(MatchStatusSchema, 6).optional(),
  ruleIds: uniqueList(MatchRuleIdSchema, 5).optional(),
  page: PageSchema.default(1),
});
export type MatchQuery = z.input<typeof MatchQuerySchema>;

/** Anomaly center query. */
export const AnomalyQuerySchema = z.strictObject({
  types: uniqueList(AnomalyTypeSchema, 8).optional(),
  page: PageSchema.default(1),
});
export type AnomalyQuery = z.input<typeof AnomalyQuerySchema>;
