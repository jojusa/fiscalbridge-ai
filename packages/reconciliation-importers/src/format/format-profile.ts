import { err, FormatProfileSchema, ok, validate, type FormatProfile, type Result } from "@fiscalbridge/financial-contracts";

export type FormatProfileErrorCode = "FORMAT_PROFILE_INVALID";

/**
 * Checks a Format_Profile before an import (Requirement 5.4, 5.5).
 *
 * Returns `FORMAT_PROFILE_INVALID` when the value does not match the contract
 * schema (delimiter `,` `;` or tab; decimal `.` or `,`; thousands none, `.`, `,`
 * or space; a supported date format) or when the decimal separator equals the
 * thousands separator, because `1.234` would then have two meanings.
 * The importer runs this once per file, before any row is read.
 */
export function checkFormatProfile(input: unknown): Result<FormatProfile, FormatProfileErrorCode> {
  const parsed = validate(FormatProfileSchema, input);
  if (!parsed.ok) return err("FORMAT_PROFILE_INVALID");
  if (parsed.value.decimal === parsed.value.thousands) return err("FORMAT_PROFILE_INVALID");
  return ok(parsed.value);
}
