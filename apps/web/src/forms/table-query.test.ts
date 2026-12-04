import { AnomalyQuerySchema, MatchQuerySchema, MovementQuerySchema, PendingMovementQuerySchema } from "@fiscalbridge/reconciliation-application";
import { describe, expect, it } from "vitest";
import {
  ANOMALY_FIELDS,
  MOVEMENT_FIELDS,
  PENDING_MOVEMENT_FIELDS,
  RECONCILED_MATCH_FIELDS,
  nextSort,
  paramValues,
  parseTableQuery,
  queryInput,
  tableHref,
  valuesOutside,
} from "./table-query";

describe("paramValues and queryInput (URL → schema input)", () => {
  it("drops empty values, splits lists on commas and converts digit-only pages", () => {
    const values = paramValues(
      { search: "", statuses: ["Pending_Review, Unmatched", ""], page: "3", currency: "USD", unknown: "x" },
      MOVEMENT_FIELDS,
    );
    expect(values).toEqual({ statuses: ["Pending_Review", "Unmatched"], currency: ["USD"], page: ["3"] });
    expect(queryInput(values, MOVEMENT_FIELDS)).toEqual({ statuses: ["Pending_Review", "Unmatched"], currency: "USD", page: 3 });
  });

  it("passes non-digit pages and repeated text fields through so the schema reports them", () => {
    const values = paramValues({ page: "2.5", search: ["a", "b"] }, MOVEMENT_FIELDS);
    expect(queryInput(values, MOVEMENT_FIELDS)).toEqual({ search: ["a", "b"], page: "2.5" });
  });

  it("maps a renamed URL parameter to its schema key", () => {
    const values = paramValues({ matchPage: "2", page: "7" }, RECONCILED_MATCH_FIELDS);
    expect(queryInput(values, RECONCILED_MATCH_FIELDS)).toEqual({ page: 2 });
  });

  it("ignores a __proto__ parameter instead of touching the prototype", () => {
    const raw = JSON.parse('{"__proto__":"x","page":"1"}') as Record<string, string>;
    const input = queryInput(paramValues(raw, MOVEMENT_FIELDS), MOVEMENT_FIELDS);
    expect(input).toEqual({ page: 1 });
    expect(Object.getPrototypeOf(input)).toBe(Object.prototype);
  });
});

describe("parseTableQuery", () => {
  it("returns the schema output with defaults for a valid query", () => {
    const parsed = parseTableQuery(MovementQuerySchema, { sortBy: "amount", sortDirection: "desc", currency: "COP", amountMin: "10" }, MOVEMENT_FIELDS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.parsed).toMatchObject({ sortBy: "amount", sortDirection: "desc", page: 1, currency: "COP", amountMin: "10" });
    expect(parsed.input).toEqual({ sortBy: "amount", sortDirection: "desc", currency: "COP", amountMin: "10" });
  });

  it("reports issues with query.<param> paths and stable codes", () => {
    const parsed = parseTableQuery(
      MovementQuerySchema,
      { page: "0", sortBy: "nope", amountMin: "1,5", dateFrom: "2026-02-10", dateTo: "2026-02-01" },
      MOVEMENT_FIELDS,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    const byPath = new Map(parsed.issues.map((issue) => [issue.path, issue.code]));
    expect(byPath.get("query.page")).toBe("PAGE_INVALID");
    expect(byPath.get("query.sortBy")).toBe("SORT_INVALID");
    expect(byPath.get("query.amountMin")).toBe("AMOUNT_BOUND_INVALID");
    expect(parsed.issues.every((issue) => issue.path.startsWith("query."))).toBe(true);
    expect(parsed.values).toMatchObject({ page: ["0"], sortBy: ["nope"] });
  });

  it("names the renamed URL parameter in issue paths", () => {
    const parsed = parseTableQuery(MatchQuerySchema, { matchPage: "0" }, RECONCILED_MATCH_FIELDS);
    expect(!parsed.ok && parsed.issues.map((issue) => [issue.path, issue.code])).toEqual([["query.matchPage", "PAGE_INVALID"]]);
  });

  it("does not let the pending screen accept a status filter and ignores it instead", () => {
    const parsed = parseTableQuery(PendingMovementQuerySchema, { statuses: "Auto_Reconciled", page: "2" }, PENDING_MOVEMENT_FIELDS);
    expect(parsed.ok && parsed.input).toEqual({ page: 2 });
  });

  it("validates anomaly type lists", () => {
    expect(parseTableQuery(AnomalyQuerySchema, { types: "Ambiguous_Match,Amount_Difference" }, ANOMALY_FIELDS).ok).toBe(true);
    const bad = parseTableQuery(AnomalyQuerySchema, { types: "Not_A_Type" }, ANOMALY_FIELDS);
    expect(!bad.ok && bad.issues[0]?.path.startsWith("query.types")).toBe(true);
  });
});

describe("tableHref, valuesOutside and nextSort", () => {
  it("builds stable same-origin links, replacing and removing parameters", () => {
    const values = { search: ["ref 1"], statuses: ["Pending_Review", "Unmatched"], page: ["2"] };
    expect(tableHref("/dashboard", values, { page: "3" })).toBe("/dashboard?search=ref+1&statuses=Pending_Review%2CUnmatched&page=3");
    expect(tableHref("/dashboard", values, { page: undefined, search: undefined, statuses: undefined })).toBe("/dashboard");
    expect(tableHref("/reconciled", { page: ["2"] }, { matchPage: "4" })).toBe("/reconciled?page=2&matchPage=4");
  });

  it("encodes untrusted search text as a query value only", () => {
    const href = tableHref("/pending", { search: ['"><script>alert(1)</script>&page=9'] });
    expect(href.startsWith("/pending?search=")).toBe(true);
    expect(new URL(href, "http://localhost").searchParams.get("search")).toBe('"><script>alert(1)</script>&page=9');
    expect(new URL(href, "http://localhost").searchParams.get("page")).toBeNull();
  });

  it("keeps the values of other tables", () => {
    expect(valuesOutside({ page: ["2"], matchPage: ["3"], search: ["x"] }, MOVEMENT_FIELDS)).toEqual({ matchPage: ["3"] });
  });

  it("toggles the direction of the current sort column and starts other columns ascending", () => {
    expect(nextSort({ sortBy: "date", sortDirection: "asc" }, "date")).toEqual({ sortBy: "date", sortDirection: "desc" });
    expect(nextSort({ sortBy: "date", sortDirection: "desc" }, "date")).toEqual({ sortBy: "date", sortDirection: "asc" });
    expect(nextSort({ sortBy: "date", sortDirection: "desc" }, "amount")).toEqual({ sortBy: "amount", sortDirection: "asc" });
  });
});
