import { z } from "zod";
import { coded, codedError } from "./issue.js";
import {
  AmountLayoutSchema,
  ImportWarningCodeSchema,
  MovementSourceSchema,
  RowErrorCodeSchema,
  ZeroAmountPolicySchema,
} from "./enums.js";
import { MovementSchema } from "./movement.js";
import {
  AccountScopeIdSchema,
  ContractVersionSchema,
  CountSchema,
  CurrencyCodeSchema,
  PositiveIntSchema,
  Sha256HexSchema,
} from "./primitives.js";
import { versioned } from "./versioned.js";

/**
 * Text parsing settings (Requirement 5.4). Structural only: the importer
 * reports `FORMAT_PROFILE_INVALID` when decimal and thousands separators are equal.
 */
export const FormatProfileSchema = z.strictObject({
  delimiter: z.enum([",", ";", "\t"], codedError("DELIMITER_INVALID", "Delimiter must be comma, semicolon or tab")),
  decimal: z.enum([".", ","], codedError("DECIMAL_SEPARATOR_INVALID", "Decimal separator must be '.' or ','")),
  thousands: z.enum(["", ".", ",", " "], codedError("THOUSANDS_SEPARATOR_INVALID", "Thousands separator must be none, '.', ',' or space")),
  dateFormat: z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"], codedError("DATE_FORMAT_INVALID", "Unsupported date format")),
});
export type FormatProfile = z.infer<typeof FormatProfileSchema>;

const typeValue = z.string().min(1).max(64);

/**
 * Sign_Convention (Glossary). Which fields apply depends on the Amount_Layout;
 * the importer reports `IMPORT_PROFILE_INVALID` for unusable Absolute_With_Type lists.
 */
export const SignConventionSchema = z.strictObject({
  invertSign: z.boolean().optional(),
  inflowColumn: z.enum(["debit", "credit"], codedError("INFLOW_COLUMN_INVALID", "Inflow column must be debit or credit")).optional(),
  inflowTypeValues: z.array(typeValue).max(50).optional(),
  outflowTypeValues: z.array(typeValue).max(50).optional(),
});
export type SignConvention = z.infer<typeof SignConventionSchema>;

const headerName = z.string().min(1).max(200);

/** Assignment of CSV header names to canonical fields (Glossary: Column_Mapping). */
export const ColumnMappingSchema = z.strictObject({
  date: headerName.optional(),
  amount: headerName.optional(),
  debit: headerName.optional(),
  credit: headerName.optional(),
  movementType: headerName.optional(),
  currency: headerName.optional(),
  reference: headerName.optional(),
  description: headerName.optional(),
  externalId: headerName.optional(),
});
export type ColumnMapping = z.infer<typeof ColumnMappingSchema>;

/** Named, versioned import settings for one source (Glossary: Import_Profile). */
export const ImportProfileSchema = versioned(
  z.strictObject({
    contractVersion: ContractVersionSchema,
    name: z.string().min(1).max(100),
    source: MovementSourceSchema,
    format: FormatProfileSchema,
    layout: AmountLayoutSchema,
    sign: SignConventionSchema,
    mapping: ColumnMappingSchema,
    defaultCurrency: CurrencyCodeSchema,
    defaultAccountScopeId: AccountScopeIdSchema,
    zeroAmountPolicy: ZeroAmountPolicySchema.default("reject"),
  }),
);
export type ImportProfile = z.infer<typeof ImportProfileSchema>;

/** A rejected row (Requirement 5.7). */
export const RowErrorSchema = z.strictObject({
  rowNumber: PositiveIntSchema,
  column: z.string().optional(),
  code: RowErrorCodeSchema,
  message: z.string(),
  originalValue: z.string().optional(),
});
export type RowError = z.infer<typeof RowErrorSchema>;

/** Import warning, for example `DUPLICATE_ROW` listing the rows that look identical (Requirement 5.10). */
export const ImportWarningSchema = z.strictObject({
  code: ImportWarningCodeSchema,
  rowNumbers: z.array(PositiveIntSchema).min(2),
  message: z.string(),
});
export type ImportWarning = z.infer<typeof ImportWarningSchema>;

/**
 * Outcome of one import (Glossary: Import_Result). Enforces
 * `acceptedRows = movements.length`, `totalRows = acceptedRows + rejectedRows`
 * (`IMPORT_COUNTS_INCONSISTENT`, Requirement 5.12) and one Account_Scope_ID for
 * every movement (`ACCOUNT_SCOPE_MISMATCH`, Requirement 5.18).
 */
export const ImportResultSchema = versioned(
  z
    .strictObject({
      contractVersion: ContractVersionSchema,
      profile: ImportProfileSchema,
      accountScopeId: AccountScopeIdSchema,
      movements: z.array(MovementSchema),
      rowErrors: z.array(RowErrorSchema),
      warnings: z.array(ImportWarningSchema),
      totalRows: CountSchema,
      acceptedRows: CountSchema,
      rejectedRows: CountSchema,
      fileContentHash: Sha256HexSchema,
    })
    .superRefine((result, ctx) => {
      if (result.acceptedRows !== result.movements.length || result.totalRows !== result.acceptedRows + result.rejectedRows) {
        ctx.addIssue({
          code: "custom",
          path: ["totalRows"],
          message: coded("IMPORT_COUNTS_INCONSISTENT", "totalRows must equal acceptedRows + rejectedRows and acceptedRows the movement count"),
        });
      }
      result.movements.forEach((movement, index) => {
        if (movement.accountScopeId !== result.accountScopeId) {
          ctx.addIssue({
            code: "custom",
            path: ["movements", index, "accountScopeId"],
            message: coded("ACCOUNT_SCOPE_MISMATCH", "Every movement must carry the import's Account_Scope_ID"),
          });
        }
      });
    }),
);
export type ImportResult = z.infer<typeof ImportResultSchema>;
