import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as configValidate from "../src/app/api/config/validate/route";
import * as demo from "../src/app/api/demo/route";
import * as runs from "../src/app/api/runs/route";
import { SESSION_COOKIE_NAME } from "../src/server/http/constants";
import { installTestContainer, type InstalledContainer } from "../src/server/http/test-support";

/*
 * POST /api/config/validate (task 12.8; Requirements 11.8, 17.2): the
 * configuration screen draft is converted on the server and either returned as
 * a Rule_Config accepted by POST /api/runs, or rejected with field paths.
 */

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;

let installed: InstalledContainer;
beforeEach(() => {
  installed = installTestContainer();
});
afterEach(() => {
  installed.restore();
});

let cookie: string | undefined;

async function post(handler: Handler, url: string, json: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie !== undefined) headers.set("cookie", cookie);
  const response = await handler(new Request(`http://localhost${url}`, { method: "POST", headers, body: JSON.stringify(json) }), {
    params: Promise.resolve({}) as Promise<never>,
  });
  for (const setCookie of response.headers.getSetCookie()) {
    const match = new RegExp(`^(${SESSION_COOKIE_NAME}=[^;]*)`).exec(setCookie);
    if (match?.[1] !== undefined) cookie = match[1];
  }
  return { status: response.status, body: JSON.parse(await response.text()) as Record<string, unknown> };
}

const draft = {
  version: "2",
  enabledRules: ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"],
  dateToleranceDays: "5",
  r3AutoAccept: false,
  maxCandidatesPerMovement: "20",
  feeKeywords: "fee, gmf",
  amountDifferenceLimit: { COP: "5000", USD: "90071992547409.93" },
  amountDifferenceLimitBps: { COP: "", USD: "250" },
  feeMaxAmount: { COP: "50000.00", USD: "" },
};

describe("POST /api/config/validate", () => {
  beforeEach(() => {
    cookie = undefined;
  });

  it("returns the Rule_Config with Minor_Units as strings and the normalized draft", async () => {
    const { status, body } = await post(configValidate.POST, "/api/config/validate", draft);
    expect(status).toBe(200);
    expect(body.ruleConfig).toMatchObject({
      version: 2,
      dateToleranceDays: 5,
      amountDifferenceLimit: { COP: "500000", USD: "9007199254740993" },
      amountDifferenceLimitBps: { USD: 250 },
      feeMaxAmount: { COP: "5000000" },
      feeKeywords: ["FEE", "GMF"],
      groupMatching: false,
    });
    expect(body.draft).toMatchObject({ amountDifferenceLimit: { COP: "5000.00", USD: "90071992547409.93" }, feeKeywords: "FEE, GMF" });
  });

  it("answers 400 with body field paths and no stored state", async () => {
    const { status, body } = await post(configValidate.POST, "/api/config/validate", {
      ...draft,
      dateToleranceDays: "40",
      feeMaxAmount: { COP: "12.345" },
    });
    expect(status).toBe(400);
    const error = body.error as { code: string; issues: { path: string; code: string }[] };
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(error.issues.map((issue) => [issue.path, issue.code])).toEqual([
      ["body.dateToleranceDays", "VALUE_OUT_OF_RANGE"],
      ["body.feeMaxAmount.COP", "PRECISION_EXCEEDS_SCALE"],
    ]);
  });

  it("rejects a JSON number in a text field and unknown keys", async () => {
    const { status, body } = await post(configValidate.POST, "/api/config/validate", { ...draft, dateToleranceDays: 3, extra: 1 });
    expect(status).toBe(400);
    const paths = (body.error as { issues: { path: string }[] }).issues.map((issue) => issue.path);
    expect(paths).toContain("body.dateToleranceDays");
    expect(paths.some((path) => path.startsWith("body"))).toBe(true);
  });

  it("produces a Rule_Config that POST /api/runs accepts", async () => {
    const started = await post(demo.POST, "/api/demo", {});
    expect(started.status).toBe(201);
    const validated = await post(configValidate.POST, "/api/config/validate", draft);
    const created = await post(runs.POST, "/api/runs", {
      bankImportId: started.body.bankImportId,
      ledgerImportId: started.body.ledgerImportId,
      ruleConfig: validated.body.ruleConfig,
      idempotencyKey: "00000000-0000-4000-8000-000000000099",
    });
    expect(created.status).toBe(201);
  });
});
