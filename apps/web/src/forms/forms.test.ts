import { describe, expect, it } from "vitest";
import { codeMessage } from "../i18n/t";
import { layoutColumns, signDraftOf, signFor, withMapping } from "./import-profile";
import { fieldDomId, issueText, issuesAt, issuesOutside } from "./issues";

describe("import profile helpers", () => {
  it("lists the columns each Amount_Layout requires (Requirement 5.3)", () => {
    expect(layoutColumns("Signed_Column")).toEqual(["amount"]);
    expect(layoutColumns("Debit_Credit_Columns")).toEqual(["debit", "credit"]);
    expect(layoutColumns("Absolute_With_Type")).toEqual(["amount", "movementType"]);
  });

  it("sets and removes a mapped column without touching the others", () => {
    const mapping = { date: "Fecha", amount: "Monto" };
    expect(withMapping(mapping, "reference", "Ref")).toEqual({ date: "Fecha", amount: "Monto", reference: "Ref" });
    expect(withMapping(mapping, "amount", "")).toEqual({ date: "Fecha" });
    expect(mapping).toEqual({ date: "Fecha", amount: "Monto" });
  });

  it("defaults the inflow column per source and keeps only the fields of the layout", () => {
    expect(signDraftOf({}, "bank").inflowColumn).toBe("credit");
    expect(signDraftOf({}, "ledger").inflowColumn).toBe("debit");
    const draft = { invertSign: true, inflowColumn: "debit", inflowTypes: " IN, deposit ,", outflowTypes: "OUT" } as const;
    expect(signFor("Signed_Column", draft)).toEqual({ invertSign: true });
    expect(signFor("Debit_Credit_Columns", draft)).toEqual({ inflowColumn: "debit" });
    expect(signFor("Absolute_With_Type", draft)).toEqual({ inflowTypeValues: ["IN", "deposit"], outflowTypeValues: ["OUT"] });
  });
});

describe("field issues", () => {
  const issues = [
    { path: "body.feeKeywords.2", code: "FEE_KEYWORD_INVALID", message: "Fee keywords must be 1-40 characters of A-Z and 0-9" },
    { path: "body.feeKeywordsExtra", code: "X", message: "other" },
    { path: "body.dateToleranceDays", code: "INTEGER_INVALID", message: "Enter a whole number" },
  ];

  it("matches a field path and the paths below it, not sibling prefixes", () => {
    expect(issuesAt(issues, "body.feeKeywords").map((issue) => issue.path)).toEqual(["body.feeKeywords.2"]);
    expect(issuesOutside(issues, ["body.feeKeywords", "body.dateToleranceDays"]).map((issue) => issue.path)).toEqual(["body.feeKeywordsExtra"]);
  });

  it("prefers the catalog message and falls back to the API message", () => {
    expect(issueText({ code: "INTEGER_INVALID", message: "server text" })).toBe(codeMessage("INTEGER_INVALID"));
    expect(issueText({ code: "FEE_KEYWORD_INVALID", message: "server text" })).toBe("server text");
  });

  it("builds DOM-safe ids from paths", () => {
    expect(fieldDomId("body.feeMaxAmount.USD")).toBe("body-feeMaxAmount-USD");
  });
});
