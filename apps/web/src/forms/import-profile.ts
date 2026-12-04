import type { AmountLayout, ColumnMapping, MovementSource, SignConvention } from "@fiscalbridge/financial-contracts";

/*
 * Import_Profile editing helpers of the import screens (Requirements 5.2, 5.3,
 * 5.6, 5.17). They only reshape profile settings; amounts are never touched.
 */

export const MAPPING_FIELDS = [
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
export type MappingField = (typeof MAPPING_FIELDS)[number];

/** Mapping fields the Amount_Layout requires besides date and reference-or-description (Requirement 5.3). */
export function layoutColumns(layout: AmountLayout): readonly MappingField[] {
  switch (layout) {
    case "Signed_Column":
      return ["amount"];
    case "Debit_Credit_Columns":
      return ["debit", "credit"];
    case "Absolute_With_Type":
      return ["amount", "movementType"];
  }
}

/** The Column_Mapping with `field` set to `columnName`, or removed when `columnName` is empty. */
export function withMapping(mapping: ColumnMapping, field: MappingField, columnName: string): ColumnMapping {
  const kept = Object.entries(mapping).filter(([key]) => key !== field);
  return Object.fromEntries(columnName === "" ? kept : [...kept, [field, columnName]]);
}

/** Sign_Convention values as edited in the form (type lists as comma-separated text). */
export interface SignDraft {
  readonly invertSign: boolean;
  readonly inflowColumn: "debit" | "credit";
  readonly inflowTypes: string;
  readonly outflowTypes: string;
}

/** Comma-separated type values, trimmed, without empty entries. */
export function splitTypeValues(text: string): string[] {
  return text
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

/** Form values of a Sign_Convention. Missing inflow column: credit for bank, debit for ledger (default profiles). */
export function signDraftOf(sign: SignConvention, source: MovementSource): SignDraft {
  return {
    invertSign: sign.invertSign ?? false,
    inflowColumn: sign.inflowColumn ?? (source === "bank" ? "credit" : "debit"),
    inflowTypes: (sign.inflowTypeValues ?? []).join(", "),
    outflowTypes: (sign.outflowTypeValues ?? []).join(", "),
  };
}

/** The Sign_Convention fields that apply to `layout` (Requirement 5.6). */
export function signFor(layout: AmountLayout, values: SignDraft): SignConvention {
  switch (layout) {
    case "Signed_Column":
      return { invertSign: values.invertSign };
    case "Debit_Credit_Columns":
      return { inflowColumn: values.inflowColumn };
    case "Absolute_With_Type":
      return { inflowTypeValues: splitTypeValues(values.inflowTypes), outflowTypeValues: splitTypeValues(values.outflowTypes) };
  }
}
