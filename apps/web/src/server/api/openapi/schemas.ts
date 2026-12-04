import {
  AccountScopeIdSchema,
  AnomalyIdSchema,
  AnomalyTypeSchema,
  CalendarDateSchema,
  ColumnMappingSchema,
  ConfidenceLevelSchema,
  CountSchema,
  CurrencyCodeSchema,
  DirectionSchema,
  EvidenceSchema,
  ExplanationSchema,
  ExplanationSourceSchema,
  FallbackReasonCodeSchema,
  IdempotencyKeySchema,
  ImportIdSchema,
  ImportProfileSchema,
  ImportResultSchema,
  ManualDecisionKindSchema,
  ManualDecisionSchema,
  MatchIdSchema,
  MatchRuleIdSchema,
  MatchStatusSchema,
  MoneyCodec,
  MovementIdSchema,
  MovementSourceSchema,
  MovementStatusSchema,
  NormalizedReferenceSchema,
  OriginalValuesSchema,
  PositiveIntSchema,
  ReconciliationRateSchema,
  ReferenceMatchKindSchema,
  RuleConfigSchema,
  RunIdSchema,
  ScaleSchema,
  Sha256HexSchema,
  UtcTimestampSchema,
} from "@fiscalbridge/financial-contracts";
import {
  EXPORT_FORMATS,
  type AmountView,
  type AnomalyTableView,
  type DashboardView,
  type MatchDetailView,
  type MatchTableView,
  type MovementTableView,
  type PendingMovementsView,
  type RunListView,
} from "@fiscalbridge/reconciliation-application";
import type { CsvDelimiter } from "@fiscalbridge/reconciliation-importers";
import { z } from "zod";
// No relative runtime imports in that module either, so Node.js type stripping can load it.
import { RuleConfigDraftSchema } from "../../../forms/rule-config-draft.ts";
import type { AiMode } from "../../composition";

/*
 * Zod schemas of the HTTP_API inputs and outputs (Requirements 3.6, 17.1, 17.2;
 * design §9 "OpenAPI generation").
 *
 * One source of truth for two consumers:
 *   - the route handlers (`../imports.ts`, `../runs.ts`) validate path, query
 *     and JSON bodies with the request schemas below;
 *   - the OpenAPI generator (`./document.ts`) emits every schema with Zod v4
 *     `z.toJSONSchema` (draft 2020-12, `io: "input"`), and the conformance test
 *     validates real responses against the emitted document.
 *
 * Response schemas describe the JSON form of each body. Money uses the
 * Contracts `MoneyCodec`, whose input (JSON) side is a base-10 string, so the
 * document shows `minorUnits` as a string with a pattern and the decoded side
 * stays `bigint` (Requirement 4.2). View schemas are strict objects, so a
 * response field missing from the document fails the conformance test.
 *
 * This module must stay loadable by plain Node.js with type stripping (the
 * generator runs without Next.js): runtime imports are only `zod` and the
 * built workspace packages; everything else is `import type`.
 */

// ---------------------------------------------------------------- shared

/** Canonical decimal string of an amount, e.g. `-12345.67` (never a JSON number). */
const DecimalStringSchema = z.string().regex(/^-?\d+(?:\.\d+)?$/);

export const AmountViewSchema = z
  .strictObject({ money: MoneyCodec, decimal: DecimalStringSchema })
  .meta({ description: "Exact Money (Minor_Units as a base-10 string) and its canonical decimal string for display grouping." });

const ApiIssueSchema = z.strictObject({
  path: z.string().meta({ description: "Field path prefixed with `path.`, `query.` or `body.`." }),
  code: z.string().min(1),
  message: z.string(),
});

/** Every error body: `{ error: { code, message, issues? } }`. Never a stack trace. */
export const ErrorEnvelopeSchema = z
  .strictObject({
    error: z.strictObject({
      code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
      message: z.string(),
      issues: z.array(ApiIssueSchema).max(50).optional(),
    }),
  })
  .meta({ description: "Error envelope. `issues` appears only on 400 VALIDATION_FAILED responses." });

// ---------------------------------------------------------------- request: path parameters

export const RunPathSchema = z.strictObject({ runId: RunIdSchema });
export const MatchPathSchema = z.strictObject({ runId: RunIdSchema, matchId: MatchIdSchema });
export const ImportPathSchema = z.strictObject({ importId: ImportIdSchema });

// ---------------------------------------------------------------- request: query strings

export const ExportQuerySchema = z.strictObject({
  format: z.enum(EXPORT_FORMATS, { error: "EXPORT_FORMAT_INVALID: format must be csv or json" }).default("csv"),
});

// ---------------------------------------------------------------- request: JSON bodies

/** `POST /api/runs`. `ruleConfig` is validated in a second step against the Currency_Table (see `RunCreateBodyDocSchema`). */
export const CreateRunBodySchema = z.strictObject({
  bankImportId: ImportIdSchema,
  ledgerImportId: ImportIdSchema,
  /** Rule_Config in its JSON form (Minor_Units as strings); omitted → the default Rule_Config. */
  ruleConfig: z.unknown().optional(),
  idempotencyKey: IdempotencyKeySchema,
});

/**
 * Documented form of `CreateRunBodySchema`: the handler accepts any JSON value
 * for `ruleConfig` and then validates it with `RuleConfigSchema` and the
 * Currency_Table, so issues carry the `body.ruleConfig.` prefix.
 */
export const RunCreateBodyDocSchema = CreateRunBodySchema.extend({
  ruleConfig: RuleConfigSchema.optional().meta({ description: "Rule_Config (JSON form). Omitted: the default Rule_Config." }),
});

export const DECISION_BODY_KINDS = ["approve", "reject", "reverse"] as const;

/** `POST /api/runs/:runId/decisions`. `pair` (manual pairing) is P1 and answers DECISION_KIND_UNSUPPORTED. */
export const DecisionBodySchema = z.strictObject({
  kind: z.enum(DECISION_BODY_KINDS, {
    error: (issue) =>
      issue.input === undefined
        ? undefined
        : "DECISION_KIND_UNSUPPORTED: kind must be approve, reject or reverse (manual pairing is not available)",
  }),
  matchId: MatchIdSchema,
  /** 1 to 500 characters after trimming, checked by the use case (REASON_INVALID). */
  reason: z.string().meta({ description: "1 to 500 characters, not blank after trimming (400 REASON_INVALID otherwise)." }),
  expectedRunVersion: CountSchema,
  idempotencyKey: IdempotencyKeySchema,
});

/** `POST /api/runs/:runId/explanations`. */
export const ExplanationBodySchema = z.strictObject({ anomalyId: AnomalyIdSchema });

// ---------------------------------------------------------------- request: multipart bodies

export const DelimiterSchema = z.enum([",", ";", "\t"] as const satisfies readonly CsvDelimiter[], {
  error: "DELIMITER_INVALID: The delimiter must be a comma, a semicolon or a tab",
});

const CsvFileFieldSchema = z.string().meta({
  contentMediaType: "text/csv",
  description: "The CSV file (at most 2 MB and 5,000 data rows), processed in memory only.",
});

/**
 * `POST /api/imports` form fields. The handler reads the multipart body itself
 * (one `file` part plus these text fields, each at most once; unknown fields
 * are 400 UNRECOGNIZED_KEY), so this schema documents the form and names its
 * allowed fields.
 */
export const ImportUploadFormSchema = z.strictObject({
  file: CsvFileFieldSchema,
  source: MovementSourceSchema,
  profile: z
    .string()
    .meta({
      contentMediaType: "application/json",
      contentSchema: { $ref: "#/components/schemas/ImportProfile" },
      description: "Import_Profile as JSON text. Omitted: the profile proposed from the file header.",
    })
    .optional(),
  accountScopeId: AccountScopeIdSchema.optional().meta({ description: "Omitted: the profile's defaultAccountScopeId." }),
});

/** `POST /api/imports/propose` form fields (nothing is stored). */
export const ImportProposalFormSchema = z.strictObject({
  file: CsvFileFieldSchema,
  source: MovementSourceSchema,
  delimiter: DelimiterSchema.optional().meta({ description: "Omitted: the most frequent of `,`, `;` and tab in the header line." }),
});

/** Text fields of a multipart form schema (every field except `file`). */
export function formTextFields(schema: z.ZodObject): string[] {
  return Object.keys(schema.shape).filter((key) => key !== "file");
}

// ---------------------------------------------------------------- response: query views

const ImportCountsViewSchema = z.strictObject({
  totalRows: CountSchema,
  acceptedRows: CountSchema,
  rejectedRows: CountSchema,
  warningCount: CountSchema,
});

export const RunHeaderSchema = z.strictObject({
  runId: RunIdSchema,
  accountScopeId: AccountScopeIdSchema,
  createdAt: UtcTimestampSchema,
  runVersion: CountSchema.meta({ description: "Current Run_Version: the expected Run_Version of the next decision." }),
  engineVersion: PositiveIntSchema,
  ruleConfigVersion: PositiveIntSchema,
  bankImport: ImportCountsViewSchema,
  ledgerImport: ImportCountsViewSchema,
});

export const RunListViewSchema = z.strictObject({
  runs: z.array(RunHeaderSchema),
  latestRunId: RunIdSchema.nullable(),
});

const StatusTotalViewSchema = z.strictObject({ status: MovementStatusSchema, count: CountSchema, total: AmountViewSchema });
const AnomalyCountViewSchema = z.strictObject({ type: AnomalyTypeSchema, count: CountSchema });

const CurrencyDashboardSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  scale: ScaleSchema,
  bankCount: CountSchema,
  bankTotal: AmountViewSchema,
  ledgerCount: CountSchema,
  ledgerTotal: AmountViewSchema,
  reconciledAmount: AmountViewSchema,
  pendingAmount: AmountViewSchema,
  reconciliationRate: ReconciliationRateSchema,
  anomalyCounts: z.array(AnomalyCountViewSchema),
  bankByStatus: z.array(StatusTotalViewSchema),
  ledgerByStatus: z.array(StatusTotalViewSchema),
});

const BarBpsSchema = z
  .int()
  .min(0)
  .max(10_000)
  .meta({ description: "Bar length in basis points of the currency's largest daily total (reconciled + pending), rounded down." });

const TimelinePointSchema = z.strictObject({
  date: CalendarDateSchema,
  reconciled: AmountViewSchema,
  reconciledCount: CountSchema,
  pending: AmountViewSchema,
  pendingCount: CountSchema,
  reconciledBarBps: BarBpsSchema,
  pendingBarBps: BarBpsSchema,
});

export const DashboardViewSchema = z.strictObject({
  run: RunHeaderSchema,
  currencies: z.array(CurrencyDashboardSchema),
  showTimeline: z.boolean(),
  timeline: z.array(z.strictObject({ currency: CurrencyCodeSchema, points: z.array(TimelinePointSchema) })),
});

const movementRowShape = {
  source: MovementSourceSchema,
  movementId: MovementIdSchema,
  externalId: z.string().optional(),
  accountScopeId: AccountScopeIdSchema,
  date: CalendarDateSchema,
  signedAmount: AmountViewSchema,
  direction: DirectionSchema,
  originalAmountText: z.string(),
  originalReference: z.string(),
  normalizedReference: NormalizedReferenceSchema,
  description: z.string(),
  status: MovementStatusSchema,
  anomalyTypes: z.array(AnomalyTypeSchema),
  activeMatchIds: z.array(MatchIdSchema),
  reversedMatchIds: z.array(MatchIdSchema),
  freedByReversal: z.boolean(),
};

export const MovementRowSchema = z.strictObject(movementRowShape);
const MovementDetailSchema = z.strictObject({ ...movementRowShape, originalValues: OriginalValuesSchema, sourceRowNumber: PositiveIntSchema });

function pageOf<Row extends z.ZodType>(row: Row) {
  return z.strictObject({
    rows: z.array(row),
    page: PositiveIntSchema,
    pageSize: PositiveIntSchema,
    totalRows: CountSchema,
    totalPages: CountSchema,
  });
}

export const MovementPageSchema = pageOf(MovementRowSchema);

export const MovementTableViewSchema = z.strictObject({ run: RunHeaderSchema, page: MovementPageSchema });

const ReversalEntrySchema = z.strictObject({
  matchId: MatchIdSchema,
  ruleId: MatchRuleIdSchema,
  bankMovementId: MovementIdSchema,
  ledgerMovementId: MovementIdSchema,
  reason: z.string(),
  actor: Sha256HexSchema,
  timestamp: UtcTimestampSchema,
  runVersion: CountSchema,
});

export const PendingMovementsViewSchema = z.strictObject({
  run: RunHeaderSchema,
  page: MovementPageSchema,
  reversalHistory: z.array(ReversalEntrySchema),
  freedMovements: z
    .array(MovementRowSchema)
    .meta({ description: "Every movement freed by a Reversal (ignores filters and pages), by source then Movement_ID." }),
});

const MatchDecisionKindSchema = z.enum(DECISION_BODY_KINDS);

const DecisionViewSchema = z.strictObject({
  kind: ManualDecisionKindSchema,
  reason: z.string(),
  actor: Sha256HexSchema,
  timestamp: UtcTimestampSchema,
  expectedRunVersion: CountSchema,
  runVersion: CountSchema,
});

export const MatchDetailViewSchema = z.strictObject({
  run: RunHeaderSchema,
  matchId: MatchIdSchema,
  ruleId: MatchRuleIdSchema,
  status: MatchStatusSchema,
  confidenceLevel: ConfidenceLevelSchema,
  supersededBy: MatchIdSchema.optional(),
  evidence: EvidenceSchema,
  bank: MovementDetailSchema,
  ledger: MovementDetailSchema,
  amountDifference: AmountViewSchema.optional(),
  dateDifferenceDays: z.int().optional(),
  referenceMatchKind: ReferenceMatchKindSchema.optional(),
  anomalies: z.array(z.strictObject({ anomalyId: AnomalyIdSchema, type: AnomalyTypeSchema })),
  decisions: z.array(DecisionViewSchema),
  allowedDecisions: z.array(MatchDecisionKindSchema),
});

const MatchRowSchema = z.strictObject({
  matchId: MatchIdSchema,
  ruleId: MatchRuleIdSchema,
  status: MatchStatusSchema,
  confidenceLevel: ConfidenceLevelSchema,
  bankMovementId: MovementIdSchema,
  ledgerMovementId: MovementIdSchema,
  bankDate: CalendarDateSchema,
  ledgerDate: CalendarDateSchema,
  bankAmount: AmountViewSchema,
  ledgerAmount: AmountViewSchema,
  amountDifference: AmountViewSchema.optional(),
  dateDifferenceDays: z.int().optional(),
  allowedDecisions: z.array(MatchDecisionKindSchema),
});

export const MatchPageSchema = pageOf(MatchRowSchema);
export const MatchTableViewSchema = z.strictObject({ run: RunHeaderSchema, page: MatchPageSchema });

const AnomalyRowSchema = z.strictObject({
  anomalyId: AnomalyIdSchema,
  type: AnomalyTypeSchema,
  ruleId: z.string(),
  confidenceLevel: ConfidenceLevelSchema,
  movements: z.array(
    z.strictObject({
      movementId: MovementIdSchema,
      source: MovementSourceSchema,
      date: CalendarDateSchema,
      signedAmount: AmountViewSchema,
      status: MovementStatusSchema,
    }),
  ),
  amountDifference: AmountViewSchema.optional(),
  dateDifferenceDays: z.int().optional(),
  candidateTotal: CountSchema.optional(),
  relatedMatchIds: z
    .array(MatchIdSchema)
    .meta({ description: "Matches (any status) involving a movement of the anomaly, by rule priority then Match ID." }),
});

export const AnomalyPageSchema = pageOf(AnomalyRowSchema);
export const AnomalyTableViewSchema = z.strictObject({
  run: RunHeaderSchema,
  typeCounts: z.array(AnomalyCountViewSchema).meta({ description: "Anomalies of the whole run per type, ignoring the type filter." }),
  page: AnomalyPageSchema,
});

// ---------------------------------------------------------------- response: endpoint bodies

export const DemoResponseSchema = z.strictObject({
  runId: RunIdSchema,
  runVersion: CountSchema,
  created: z.boolean(),
  bankImportId: ImportIdSchema,
  ledgerImportId: ImportIdSchema,
  dashboard: DashboardViewSchema,
});

export const ImportResponseSchema = z.strictObject({
  importId: ImportIdSchema,
  created: z.boolean().meta({ description: "False when the same file, profile and Account_Scope_ID were already imported in this session." }),
  importResult: ImportResultSchema,
});

export const ImportProposalSchema = z.strictObject({
  source: MovementSourceSchema,
  delimiter: DelimiterSchema,
  header: z.array(z.string()),
  dataRowCount: CountSchema,
  profile: ImportProfileSchema,
  mapping: ColumnMappingSchema,
});

export const RunCreatedSchema = z.strictObject({
  runId: RunIdSchema,
  runVersion: CountSchema,
  created: z.boolean().meta({ description: "False when the Idempotency_Key replayed an existing run." }),
  accountScopeId: AccountScopeIdSchema,
  createdAt: UtcTimestampSchema,
});

const MatchTransitionSchema = z.strictObject({
  matchId: MatchIdSchema,
  from: MatchStatusSchema,
  to: MatchStatusSchema,
  cause: z.enum(["decision", "supersede", "restore"]),
});

export const DecisionResponseSchema = z.strictObject({
  runId: RunIdSchema,
  runVersion: CountSchema,
  replayed: z.boolean(),
  decision: ManualDecisionSchema,
  transitions: z.array(MatchTransitionSchema),
});

export const ExplanationResponseSchema = z.strictObject({
  runId: RunIdSchema,
  runVersion: CountSchema,
  anomalyId: AnomalyIdSchema,
  source: ExplanationSourceSchema,
  fallbackReason: FallbackReasonCodeSchema.optional(),
  explanation: ExplanationSchema,
});

export const AI_MODE_VALUES = ["deterministic", "simulated", "real"] as const satisfies readonly AiMode[];

export const ConfigDefaultsSchema = z.strictObject({
  aiMode: z.enum(AI_MODE_VALUES),
  currencies: z.array(z.strictObject({ code: CurrencyCodeSchema, scale: ScaleSchema })),
  ruleConfig: RuleConfigSchema,
  importProfiles: z.strictObject({ bank: ImportProfileSchema, ledger: ImportProfileSchema }),
  limits: z.strictObject({
    maxFileBytes: PositiveIntSchema,
    maxDataRows: PositiveIntSchema,
    maxImportsPerSession: PositiveIntSchema,
    maxRunsPerSession: PositiveIntSchema,
    maxReasonLength: PositiveIntSchema,
    pageSize: PositiveIntSchema,
  }),
});

/** `POST /api/config/validate` request body: the configuration screen draft (every value as text). */
export { RuleConfigDraftSchema };

export const ConfigValidationSchema = z
  .strictObject({ ruleConfig: RuleConfigSchema, draft: RuleConfigDraftSchema })
  .meta({
    description:
      "`ruleConfig`: the Rule_Config (JSON form), ready for the `ruleConfig` field of POST /api/runs. `draft`: the normalized draft (canonical decimals, upper-case Fee_Keywords) for the form.",
  });

/** `text/csv` export body. */
export const CsvTextSchema = z.string().meta({ description: "RFC 4180 CSV in the Default_Format_Profile, one row per movement." });

// ---------------------------------------------------------------- compile-time checks

/** `T` with every `readonly` removed, recursively (views are readonly, Zod outputs are not). */
type DeepMutable<T> = T extends bigint | string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer Item)[]
    ? DeepMutable<Item>[]
    : { -readonly [Key in keyof T]: DeepMutable<T[Key]> };
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;
type Matches<S extends z.ZodType, View> = MutuallyAssignable<z.output<S>, DeepMutable<View>>;

/**
 * Fails to compile when a view schema drifts from the Application_Layer view
 * type it documents (decoded side: Money with bigint Minor_Units).
 */
export type ViewSchemasMatchViews = [
  Expect<Matches<typeof AmountViewSchema, AmountView>>,
  Expect<Matches<typeof RunListViewSchema, RunListView>>,
  Expect<Matches<typeof DashboardViewSchema, DashboardView>>,
  Expect<Matches<typeof MovementTableViewSchema, MovementTableView>>,
  Expect<Matches<typeof PendingMovementsViewSchema, PendingMovementsView>>,
  Expect<Matches<typeof MatchDetailViewSchema, MatchDetailView>>,
  Expect<Matches<typeof MatchTableViewSchema, MatchTableView>>,
  Expect<Matches<typeof AnomalyTableViewSchema, AnomalyTableView>>,
];
