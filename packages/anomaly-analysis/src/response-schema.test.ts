import { ANOMALY_TYPES, REVIEW_ACTIONS, UNCERTAINTY_LEVELS } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { EVIDENCE_FACT_FIELDS, MOVEMENT_FACT_FIELDS } from "./evidence-reader.js";
import { EXPLANATION_RESPONSE_JSON_SCHEMA, EXPLANATION_RESPONSE_SCHEMA_NAME } from "./response-schema.js";

/*
 * Structural checks of the JSON schema sent to a provider that supports strict Structured Outputs.
 * The rules below are the documented limits of that mode: every object lists all its properties as
 * required and forbids extras, only a small keyword subset is used, nesting stays shallow. Size and
 * relational limits (maxItems, maxLength, citations, amounts) stay with the Explanation validator.
 */

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type Schema = { readonly [key: string]: Json };

const ALLOWED_KEYWORDS = new Set(["type", "properties", "required", "additionalProperties", "items", "enum"]);
const MAX_NESTING = 10;

function isSchema(value: Json | undefined): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every schema node below `node`, with its nesting depth (objects and arrays each add one level). */
function walk(node: Schema, depth = 1, found: { node: Schema; depth: number }[] = []): { node: Schema; depth: number }[] {
  found.push({ node, depth });
  const properties = node.properties;
  if (isSchema(properties)) {
    for (const child of Object.values(properties)) if (isSchema(child)) walk(child, depth + 1, found);
  }
  if (isSchema(node.items)) walk(node.items, depth + 1, found);
  return found;
}

const root = EXPLANATION_RESPONSE_JSON_SCHEMA as unknown as Schema;

describe("EXPLANATION_RESPONSE_JSON_SCHEMA", () => {
  it("has a schema name the provider accepts", () => {
    expect(EXPLANATION_RESPONSE_SCHEMA_NAME).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("is a root object, as strict structured outputs require", () => {
    expect(root.type).toBe("object");
  });

  it("lists every property of every object as required and forbids additional properties", () => {
    for (const { node } of walk(root)) {
      if (node.type !== "object") continue;
      const properties = node.properties;
      expect(isSchema(properties)).toBe(true);
      expect(node.additionalProperties).toBe(false);
      expect([...(node.required as readonly string[])].sort()).toEqual(Object.keys(properties as Schema).sort());
    }
  });

  it("uses only the keywords allowed here and stays within the nesting limit", () => {
    for (const { node, depth } of walk(root)) {
      expect(Object.keys(node).filter((key) => !ALLOWED_KEYWORDS.has(key))).toEqual([]);
      expect(depth).toBeLessThanOrEqual(MAX_NESTING);
    }
  });

  it("expresses the optional contract fields as nullable, never as missing", () => {
    const properties = root.properties as Schema;
    expect((properties.ruleId as Schema).type).toEqual(["string", "null"]);
    const fact = (properties.verifiedFacts as Schema).items as Schema;
    expect(((fact.properties as Schema).movementId as Schema).type).toEqual(["string", "null"]);
    expect(((fact.properties as Schema).currency as Schema).type).toEqual(["string", "null"]);
  });

  it("describes exactly the fields the model returns: no contractVersion, source or fallbackReason", () => {
    expect(Object.keys(root.properties as Schema).sort()).toEqual(
      ["anomalyType", "citedMovementIds", "hypotheses", "recommendations", "ruleId", "summary", "uncertainty", "verifiedFacts"].sort(),
    );
  });

  it("keeps its enums equal to the contract values", () => {
    const properties = root.properties as Schema;
    expect((properties.anomalyType as Schema).enum).toEqual([...ANOMALY_TYPES]);
    expect((properties.uncertainty as Schema).enum).toEqual([...UNCERTAINTY_LEVELS]);
    expect(((properties.recommendations as Schema).items as Schema).enum).toEqual([...REVIEW_ACTIONS]);
    const factProperties = ((properties.verifiedFacts as Schema).items as Schema).properties as Schema;
    expect([...((factProperties.field as Schema).enum as readonly string[])].sort()).toEqual(
      [...new Set<string>([...MOVEMENT_FACT_FIELDS, ...EVIDENCE_FACT_FIELDS])].sort(),
    );
    const hypothesis = (properties.hypotheses as Schema).items as Schema;
    expect(((hypothesis.properties as Schema).label as Schema).enum).toEqual(["hypothesis"]);
  });

  it("cannot be modified by a caller", () => {
    expect(Object.isFrozen(EXPLANATION_RESPONSE_JSON_SCHEMA)).toBe(true);
    expect(Object.isFrozen(EXPLANATION_RESPONSE_JSON_SCHEMA.properties)).toBe(true);
  });
});
