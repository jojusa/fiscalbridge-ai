import {
  CONTRACT_VERSION,
  canonicalHash,
  err,
  ImportProfileSchema,
  ok,
  validate,
  type AmountLayout,
  type ColumnMapping,
  type CurrencyCode,
  type FormatProfile,
  type ImportProfile,
  type MovementSource,
  type Result,
  type SignConvention,
} from "@fiscalbridge/financial-contracts";
import { headerKey } from "./csv/parse.js";
import { checkFormatProfile } from "./format/format-profile.js";

/**
 * Import_Profiles, Column_Mapping proposal, profile checks and the profile
 * fingerprint (Requirements 5.2, 5.3, 5.17, 5.19; design §3.4, §3.11).
 *
 * Bank and ledger profiles are separate values. Each import applies only its
 * own profile, so the two files of one Reconciliation_Run can use different
 * Amount_Layouts and Sign_Conventions (Requirement 5.19).
 */

// ---------------------------------------------------------------- defaults

/** Default_Format_Profile: comma, `.` decimal, no thousands separator, `YYYY-MM-DD`. */
export const DEFAULT_FORMAT_PROFILE: Readonly<FormatProfile> = Object.freeze({
  delimiter: ",",
  decimal: ".",
  thousands: "",
  dateFormat: "YYYY-MM-DD",
});

/** Default Currency_Code proposed for an import. The user can change it before import. */
export const DEFAULT_IMPORT_CURRENCY: CurrencyCode = "COP";

/** Default Account_Scope_ID proposed for an import: synthetic, `DEMO-` prefixed. */
export const DEFAULT_ACCOUNT_SCOPE_ID = "DEMO-ACC-001";

export const DEFAULT_BANK_PROFILE_NAME = "Default bank profile";
export const DEFAULT_LEDGER_PROFILE_NAME = "Default ledger profile";

/**
 * Default_Bank_Profile: Signed_Column with Invert_Sign false. The Sign_Convention
 * also names credit as the Inflow column, used when the user switches the
 * layout to Debit_Credit_Columns. Type lists start empty; the user fills them
 * when selecting Absolute_With_Type. The mapping starts empty; see
 * `proposeProfileAndMapping`. Returns a fresh object on every call.
 */
export function defaultBankProfile(mapping: ColumnMapping = {}): ImportProfile {
  return {
    contractVersion: CONTRACT_VERSION,
    name: DEFAULT_BANK_PROFILE_NAME,
    source: "bank",
    format: { ...DEFAULT_FORMAT_PROFILE },
    layout: "Signed_Column",
    sign: { invertSign: false, inflowColumn: "credit", inflowTypeValues: [], outflowTypeValues: [] },
    mapping: { ...mapping },
    defaultCurrency: DEFAULT_IMPORT_CURRENCY,
    defaultAccountScopeId: DEFAULT_ACCOUNT_SCOPE_ID,
    zeroAmountPolicy: "reject",
  };
}

/**
 * Default_Ledger_Profile: Debit_Credit_Columns with debit as the Inflow column
 * (a debit to the bank account in the ledger is money coming in). Invert_Sign
 * false applies when the user switches to Signed_Column. Type lists start empty.
 * Returns a fresh object on every call.
 */
export function defaultLedgerProfile(mapping: ColumnMapping = {}): ImportProfile {
  return {
    contractVersion: CONTRACT_VERSION,
    name: DEFAULT_LEDGER_PROFILE_NAME,
    source: "ledger",
    format: { ...DEFAULT_FORMAT_PROFILE },
    layout: "Debit_Credit_Columns",
    sign: { invertSign: false, inflowColumn: "debit", inflowTypeValues: [], outflowTypeValues: [] },
    mapping: { ...mapping },
    defaultCurrency: DEFAULT_IMPORT_CURRENCY,
    defaultAccountScopeId: DEFAULT_ACCOUNT_SCOPE_ID,
    zeroAmountPolicy: "reject",
  };
}

/** Default_Bank_Profile or Default_Ledger_Profile for a source. */
export function defaultProfile(source: MovementSource, mapping: ColumnMapping = {}): ImportProfile {
  return source === "bank" ? defaultBankProfile(mapping) : defaultLedgerProfile(mapping);
}

// ---------------------------------------------------------------- synonyms

/** Canonical fields of a Column_Mapping, in the order the UI lists them. */
export const CANONICAL_FIELDS = [
  "date",
  "amount",
  "debit",
  "credit",
  "movementType",
  "currency",
  "reference",
  "description",
  "externalId",
] as const satisfies readonly (keyof ColumnMapping)[];
export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

/**
 * Documented header synonym list per canonical field (Requirement 5.2).
 *
 * Matching: a header matches a synonym when `synonymKey(header)` equals the
 * synonym. `synonymKey` trims, case-folds (`headerKey`), removes accents
 * (NFKD, combining marks dropped) and turns each run of spaces, `_`, `-`, `.`
 * or `/` into one space. So `Fecha`, `FECHA` and ` fecha ` match `fecha`;
 * `External_ID` and `external-id` match `external id`; `Débito` matches `debito`.
 *
 * Synonyms are written in key form. The lists are disjoint, so a header
 * matches at most one canonical field and is never mapped to two fields.
 *
 * Choice: when several headers match one field, the header matching the
 * earliest synonym in the list wins; on a tie (two headers with the same key,
 * such as `Date` and `date_`) the leftmost header wins. A field with no
 * matching header stays unmapped and the user maps it by hand.
 *
 * Deliberately absent: words whose sign meaning depends on the source, such as
 * `deposit` or `withdrawal`, so a proposal can never silently flip a sign.
 * The user maps such columns explicitly.
 */
export const COLUMN_SYNONYMS: Readonly<Record<CanonicalField, readonly string[]>> = Object.freeze({
  date: [
    "date",
    "transaction date",
    "posting date",
    "booking date",
    "value date",
    "fecha",
    "fecha movimiento",
    "fecha transaccion",
    "fecha operacion",
    "fecha valor",
  ],
  amount: ["amount", "signed amount", "transaction amount", "value", "monto", "importe", "valor"],
  debit: ["debit", "debit amount", "debe", "debito", "cargo", "dr"],
  credit: ["credit", "credit amount", "haber", "credito", "abono", "cr"],
  movementType: ["movement type", "transaction type", "type", "tipo", "tipo movimiento", "tipo transaccion", "naturaleza"],
  currency: ["currency", "currency code", "ccy", "moneda", "divisa"],
  reference: ["reference", "ref", "reference number", "referencia", "document", "document number", "documento", "numero documento"],
  description: ["description", "details", "detail", "memo", "narrative", "concept", "descripcion", "concepto", "detalle", "glosa"],
  externalId: ["external id", "transaction id", "txn id", "id", "id transaccion", "id movimiento"],
});

/** Header names longer than the Column_Mapping limit are never proposed. */
const MAX_HEADER_NAME_LENGTH = 200;

/** Comparison key for synonym matching (see `COLUMN_SYNONYMS`). */
export function synonymKey(name: string): string {
  return headerKey(name)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\s_\-./]+/gu, " ")
    .trim();
}

const SYNONYM_RANK: ReadonlyMap<string, { readonly field: CanonicalField; readonly rank: number }> = new Map(
  CANONICAL_FIELDS.flatMap((field) => COLUMN_SYNONYMS[field].map((synonym, rank) => [synonym, { field, rank }] as const)),
);

/**
 * Proposes a Column_Mapping for a header row by synonym matching. Each value is
 * the header name exactly as read. Deterministic; never maps one header to two
 * fields. Never throws.
 */
export function proposeColumnMapping(headerRow: readonly string[]): ColumnMapping {
  const best = new Map<CanonicalField, { readonly rank: number; readonly header: string }>();
  for (const header of headerRow) {
    if (header.length > MAX_HEADER_NAME_LENGTH || header.trim() === "") continue;
    const hit = SYNONYM_RANK.get(synonymKey(header));
    if (hit === undefined) continue;
    const current = best.get(hit.field);
    // Strictly lower rank only: on equal rank the leftmost header keeps the field.
    if (current === undefined || hit.rank < current.rank) best.set(hit.field, { rank: hit.rank, header });
  }
  const mapping: ColumnMapping = {};
  for (const field of CANONICAL_FIELDS) {
    const chosen = best.get(field);
    if (chosen !== undefined) mapping[field] = chosen.header;
  }
  return mapping;
}

/**
 * Proposes the Default_Bank_Profile or Default_Ledger_Profile for the source
 * together with a Column_Mapping from the header row (Requirement 5.2). The
 * returned profile already carries the mapping. The layout is the source
 * default even when the headers suggest another layout; the user changes the
 * mapping, Format_Profile, Amount_Layout, Sign_Convention, default currency and
 * Account_Scope_ID before import, and `checkImportProfile` reports what is missing.
 */
export function proposeProfileAndMapping(
  headerRow: readonly string[],
  source: MovementSource,
): { profile: ImportProfile; mapping: ColumnMapping } {
  const mapping = proposeColumnMapping(headerRow);
  return { profile: defaultProfile(source, mapping), mapping: { ...mapping } };
}

// ---------------------------------------------------------------- checks

/** Columns each Amount_Layout reads for the amount and its sign (Requirement 5.3). */
export const LAYOUT_AMOUNT_FIELDS: Readonly<Record<AmountLayout, readonly CanonicalField[]>> = Object.freeze({
  Signed_Column: ["amount"],
  Debit_Credit_Columns: ["debit", "credit"],
  Absolute_With_Type: ["amount", "movementType"],
});

/** Columns every layout reads. */
const COMMON_FIELDS: readonly CanonicalField[] = ["date", "currency", "reference", "description", "externalId"];

/**
 * Canonical fields the importer reads for a layout, in `CANONICAL_FIELDS`
 * order. Mapped fields outside this list are ignored by the import and by the
 * profile fingerprint (for example `debit` under Signed_Column).
 */
export function fieldsUsedBy(layout: AmountLayout): readonly CanonicalField[] {
  const used = new Set<CanonicalField>([...COMMON_FIELDS, ...LAYOUT_AMOUNT_FIELDS[layout]]);
  return CANONICAL_FIELDS.filter((field) => used.has(field));
}

/** Index of the header column named `name`, compared with `headerKey`; `undefined` when absent. */
export function columnIndex(headerRow: readonly string[], name: string): number | undefined {
  const key = headerKey(name);
  const index = headerRow.findIndex((header) => headerKey(header) === key);
  return index === -1 ? undefined : index;
}

export type ColumnMappingErrorCode = "MAPPING_INCOMPLETE" | "IMPORT_PROFILE_INVALID";

/**
 * Checks a Column_Mapping for a layout.
 *
 * - `IMPORT_PROFILE_INVALID` when two fields the layout reads name the same
 *   header (compared with `headerKey`), for example debit and credit both on
 *   `Amount`: every row would then look filled twice or carry one amount as
 *   two meanings.
 * - `MAPPING_INCOMPLETE` (Requirement 5.3) when date is unmapped, a column
 *   required by the layout is unmapped (amount for Signed_Column; debit and
 *   credit for Debit_Credit_Columns; amount and movement_type for
 *   Absolute_With_Type), or both reference and description are unmapped.
 *   With `headerRow`, a mapped header that is not in the header row counts as
 *   unmapped.
 */
export function checkColumnMapping(
  mapping: ColumnMapping,
  layout: AmountLayout,
  headerRow?: readonly string[],
): Result<ColumnMapping, ColumnMappingErrorCode> {
  const seen = new Set<string>();
  for (const field of fieldsUsedBy(layout)) {
    const name = mapping[field];
    if (name === undefined) continue;
    const key = headerKey(name);
    if (seen.has(key)) return err("IMPORT_PROFILE_INVALID");
    seen.add(key);
  }
  const present = (field: CanonicalField): boolean => {
    const name = mapping[field];
    if (name === undefined || headerKey(name) === "") return false;
    return headerRow === undefined || columnIndex(headerRow, name) !== undefined;
  };
  if (!present("date")) return err("MAPPING_INCOMPLETE");
  if (!LAYOUT_AMOUNT_FIELDS[layout].every(present)) return err("MAPPING_INCOMPLETE");
  if (!present("reference") && !present("description")) return err("MAPPING_INCOMPLETE");
  return ok(mapping);
}

/**
 * Comparison key of a movement type value: trimmed and case-folded, the same
 * folding as header names (Requirements 5.6, 5.17).
 */
export function typeValueKey(value: string): string {
  return headerKey(value);
}

export type SignConventionErrorCode = "IMPORT_PROFILE_INVALID";

/**
 * Checks that the Sign_Convention can derive a sign for the layout.
 *
 * - Absolute_With_Type (Requirement 5.17): `IMPORT_PROFILE_INVALID` when
 *   Inflow_Type_Values or Outflow_Type_Values is empty or missing, when a value
 *   is blank after trimming, or when the two lists share a value after
 *   trimming and case-folding.
 * - Debit_Credit_Columns: `IMPORT_PROFILE_INVALID` when the Inflow column is
 *   missing, because the sign of a filled cell would be unknown.
 * - Signed_Column: a missing Invert_Sign means false; always valid.
 */
export function checkSignConvention(layout: AmountLayout, sign: SignConvention): Result<SignConvention, SignConventionErrorCode> {
  switch (layout) {
    case "Signed_Column":
      return ok(sign);
    case "Debit_Credit_Columns":
      return sign.inflowColumn === undefined ? err("IMPORT_PROFILE_INVALID") : ok(sign);
    case "Absolute_With_Type": {
      const inflow = (sign.inflowTypeValues ?? []).map(typeValueKey);
      const outflow = (sign.outflowTypeValues ?? []).map(typeValueKey);
      if (inflow.length === 0 || outflow.length === 0) return err("IMPORT_PROFILE_INVALID");
      if (inflow.includes("") || outflow.includes("")) return err("IMPORT_PROFILE_INVALID");
      const inflowSet = new Set(inflow);
      if (outflow.some((value) => inflowSet.has(value))) return err("IMPORT_PROFILE_INVALID");
      return ok(sign);
    }
  }
}

export type ImportProfileErrorCode =
  | "UNSUPPORTED_CONTRACT_VERSION"
  | "IMPORT_PROFILE_INVALID"
  | "FORMAT_PROFILE_INVALID"
  | "MAPPING_INCOMPLETE";

/**
 * Validates an untrusted Import_Profile before an import (Requirement 3.6) and
 * returns the typed profile or one error code. Checks run in this order and
 * stop at the first failure, so identical input always yields the same code:
 *
 * 1. Contract schema. A declared unsupported `contractVersion` is
 *    `UNSUPPORTED_CONTRACT_VERSION`; issues only under `format` are
 *    `FORMAT_PROFILE_INVALID`; any other issue is `IMPORT_PROFILE_INVALID`.
 * 2. Format_Profile separators (`FORMAT_PROFILE_INVALID`, Requirement 5.5).
 * 3. Sign_Convention for the layout (`IMPORT_PROFILE_INVALID`, Requirement 5.17).
 * 4. Column_Mapping for the layout (`IMPORT_PROFILE_INVALID` for a header used
 *    twice, `MAPPING_INCOMPLETE` per Requirement 5.3), against `headerRow` when given.
 */
export function checkImportProfile(input: unknown, headerRow?: readonly string[]): Result<ImportProfile, ImportProfileErrorCode> {
  const parsed = validate(ImportProfileSchema, input);
  if (!parsed.ok) {
    if (parsed.issues.some((issue) => issue.code === "UNSUPPORTED_CONTRACT_VERSION")) return err("UNSUPPORTED_CONTRACT_VERSION");
    const formatOnly = parsed.issues.every((issue) => issue.path === "format" || issue.path.startsWith("format."));
    return err(formatOnly ? "FORMAT_PROFILE_INVALID" : "IMPORT_PROFILE_INVALID");
  }
  const profile = parsed.value;
  const format = checkFormatProfile(profile.format);
  if (!format.ok) return format;
  const sign = checkSignConvention(profile.layout, profile.sign);
  if (!sign.ok) return sign;
  const mapping = checkColumnMapping(profile.mapping, profile.layout, headerRow);
  if (!mapping.ok) return mapping;
  return ok(profile);
}

// ---------------------------------------------------------------- fingerprint

/**
 * The semantic content of an Import_Profile: everything that changes how a
 * file is read, nothing that does not. Fields:
 *
 * - `contractVersion`, `source`, `format`, `layout`, `defaultCurrency`,
 *   `zeroAmountPolicy`, and the Account_Scope_ID (the profile default unless
 *   the import overrides it);
 * - the Sign_Convention fields the layout uses: `invertSign` (missing = false)
 *   for Signed_Column, `inflowColumn` for Debit_Credit_Columns, and the type
 *   lists as sorted, de-duplicated `typeValueKey`s for Absolute_With_Type;
 * - the mapped columns the layout reads (`fieldsUsedBy`), as `headerKey`s,
 *   because the importer finds columns by `headerKey`.
 *
 * Excluded: the human-readable `name`, and Sign_Convention or mapping entries
 * the layout ignores. Two profiles that read every file the same way therefore
 * share one fingerprint, which keeps re-import deduplication (Requirement 5.11)
 * and Movement_IDs (design §3.11) stable across cosmetic edits.
 */
export function profileSemantics(profile: ImportProfile, accountScopeId: string = profile.defaultAccountScopeId): Record<string, unknown> {
  const { sign, layout } = profile;
  const foldedList = (values: readonly string[] | undefined): string[] =>
    [...new Set((values ?? []).map(typeValueKey))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const semanticSign =
    layout === "Signed_Column"
      ? { invertSign: sign.invertSign ?? false }
      : layout === "Debit_Credit_Columns"
        ? { inflowColumn: sign.inflowColumn }
        : { inflowTypeValues: foldedList(sign.inflowTypeValues), outflowTypeValues: foldedList(sign.outflowTypeValues) };
  const semanticMapping: Record<string, string> = {};
  for (const field of fieldsUsedBy(layout)) {
    const name = profile.mapping[field];
    if (name !== undefined) semanticMapping[field] = headerKey(name);
  }
  return {
    contractVersion: profile.contractVersion,
    source: profile.source,
    format: { ...profile.format },
    layout,
    sign: semanticSign,
    mapping: semanticMapping,
    defaultCurrency: profile.defaultCurrency,
    accountScopeId,
    zeroAmountPolicy: profile.zeroAmountPolicy,
  };
}

/**
 * Profile fingerprint: lowercase hex SHA-256 of the canonical JSON (sorted
 * keys) of `profileSemantics` (design §3.11). Used in Movement_ID derivation
 * and in re-import deduplication. Pass the import's Account_Scope_ID when it
 * differs from the profile default.
 */
export function profileFingerprint(profile: ImportProfile, accountScopeId: string = profile.defaultAccountScopeId): string {
  const hash = canonicalHash(profileSemantics(profile, accountScopeId));
  // The semantics hold only strings, booleans, safe integers and plain objects
  // and arrays, which canonical JSON always accepts.
  if (!hash.ok) throw new Error(`profileFingerprint: ${hash.error}`);
  return hash.value;
}
