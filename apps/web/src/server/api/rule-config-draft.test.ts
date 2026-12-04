import { DEFAULT_CURRENCY_TABLE } from "@fiscalbridge/financial-contracts";
import { DEFAULT_RULE_CONFIG, createDefaultRuleConfig } from "@fiscalbridge/reconciliation-core";
import { describe, expect, it } from "vitest";
import type { RuleConfigDraft } from "../../forms/rule-config-draft";
import { draftFromRuleConfig, ruleConfigFromDraft } from "./rule-config-draft";

const table = DEFAULT_CURRENCY_TABLE;

function defaultDraft(): RuleConfigDraft {
  return draftFromRuleConfig(createDefaultRuleConfig(table), table);
}

describe("draftFromRuleConfig", () => {
  it("renders the default limits as decimal strings at each currency Scale", () => {
    const draft = defaultDraft();
    expect(draft.amountDifferenceLimit).toEqual({ COP: "5000.00", EUR: "5.00", JPY: "500", KWD: "1.500", USD: "5.00" });
    expect(draft.feeMaxAmount.KWD).toBe("15.000");
    expect(draft.amountDifferenceLimitBps).toEqual({ COP: "", EUR: "", JPY: "", KWD: "", USD: "" });
    expect(draft.dateToleranceDays).toBe("3");
    expect(draft.feeKeywords).toBe("COMISION, COMMISSION, FEE, GMF, 4X1000, CHARGE");
  });
});

describe("ruleConfigFromDraft", () => {
  it("round-trips the default Rule_Config exactly", () => {
    const checked = ruleConfigFromDraft(defaultDraft(), table);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.value).toEqual(DEFAULT_RULE_CONFIG);
  });

  it("converts decimal limits to bigint Minor_Units, including values above 2^53", () => {
    const draft = defaultDraft();
    const checked = ruleConfigFromDraft(
      { ...draft, amountDifferenceLimit: { ...draft.amountDifferenceLimit, COP: "90071992547409.93" }, amountDifferenceLimitBps: { ...draft.amountDifferenceLimitBps, USD: "150" } },
      table,
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.value.amountDifferenceLimit.COP).toBe(9007199254740993n);
    expect(checked.value.amountDifferenceLimitBps).toEqual({ USD: 150 });
  });

  it("treats blank per-currency values as not configured and normalizes fee keywords", () => {
    const draft = defaultDraft();
    const checked = ruleConfigFromDraft({ ...draft, feeMaxAmount: { ...draft.feeMaxAmount, USD: " " }, feeKeywords: " fee,\n gmf ,," }, table);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(Object.hasOwn(checked.value.feeMaxAmount, "USD")).toBe(false);
    expect(checked.value.feeKeywords).toEqual(["FEE", "GMF"]);
    expect(checked.value.amountDifferenceLimitBps).toBeUndefined();
  });

  it("reports one issue per invalid field with draft paths", () => {
    const draft = defaultDraft();
    const checked = ruleConfigFromDraft(
      {
        ...draft,
        dateToleranceDays: "32",
        maxCandidatesPerMovement: "abc",
        amountDifferenceLimit: { ...draft.amountDifferenceLimit, COP: "1,5", JPY: "1.5", USD: "-1" },
        amountDifferenceLimitBps: { ...draft.amountDifferenceLimitBps, EUR: "10001" },
        feeMaxAmount: { ...draft.feeMaxAmount, XXX: "1" },
        feeKeywords: "FEE, NOT OK",
      },
      table,
    );
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.issues.map((issue) => [issue.path, issue.code])).toEqual([
      ["amountDifferenceLimit.COP", "DECIMAL_INVALID"],
      ["amountDifferenceLimit.JPY", "PRECISION_EXCEEDS_SCALE"],
      ["amountDifferenceLimit.USD", "LIMIT_NEGATIVE"],
      ["amountDifferenceLimitBps.EUR", "VALUE_OUT_OF_RANGE"],
      ["dateToleranceDays", "VALUE_OUT_OF_RANGE"],
      ["feeKeywords.1", "FEE_KEYWORD_INVALID"],
      ["feeMaxAmount.XXX", "CURRENCY_UNSUPPORTED"],
      ["maxCandidatesPerMovement", "INTEGER_INVALID"],
    ]);
  });
});
