import type { z } from "zod";

/** Top-level contracts whose `contractVersion` is pre-checked by `validate` (Requirement 3.4). */
const versionedContracts = new WeakSet<z.ZodType>();

/** Registers a top-level contract schema and returns it unchanged. */
export function versioned<S extends z.ZodType>(schema: S): S {
  versionedContracts.add(schema);
  return schema;
}

/** True when `schema` is a registered top-level contract. */
export function isVersionedContract(schema: z.ZodType): boolean {
  return versionedContracts.has(schema);
}
