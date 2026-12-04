import { describe, expect, it } from "vitest";
import { codeMessage } from "../../i18n/t";
import { HTTP_STATUS_BY_CODE, errorResponse, notFoundResponse, resolveErrorCode, validationErrorResponse } from "./errors";

async function bodyOf(response: Response): Promise<unknown> {
  return JSON.parse(await response.text()) as unknown;
}

describe("error code → HTTP status", () => {
  it.each([
    ["VALIDATION_FAILED", 400],
    ["REASON_INVALID", 400],
    ["RULE_CONFIG_INVALID", 400],
    ["CSV_MALFORMED", 400],
    ["MATCH_NOT_FOUND", 404],
    ["RUN_NOT_FOUND", 404],
    ["IMPORT_NOT_FOUND", 404],
    ["ANOMALY_NOT_FOUND", 404],
    ["SESSION_NOT_FOUND", 404],
    ["VERSION_CONFLICT", 409],
    ["IDEMPOTENCY_KEY_CONFLICT", 409],
    ["INVALID_TRANSITION", 409],
    ["MOVEMENT_ALREADY_RECONCILED", 409],
    ["ACCOUNT_SCOPE_MISMATCH", 409],
    ["PAYLOAD_TOO_LARGE", 413],
    ["UNSUPPORTED_MEDIA_TYPE", 415],
    ["SESSION_LIMIT_EXCEEDED", 429],
    ["RATE_LIMIT_EXCEEDED", 429],
    ["CAPACITY_EXCEEDED", 503],
    ["IMPORT_INTERNAL_ERROR", 500],
  ] as const)("%s → %i", (code, status) => {
    expect(resolveErrorCode(code).status).toBe(status);
  });

  it("maps unknown codes to 500 INTERNAL_ERROR", () => {
    expect(resolveErrorCode("SOMETHING_NEW")).toEqual({ status: 500, publicCode: "INTERNAL_ERROR", known: false });
  });

  it("lists every code once", () => {
    const codes = [...HTTP_STATUS_BY_CODE.keys()];
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("error responses", () => {
  it("uses one envelope with a catalog message and no-store", async () => {
    const response = errorResponse("VERSION_CONFLICT");
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await bodyOf(response)).toEqual({ error: { code: "VERSION_CONFLICT", message: codeMessage("VERSION_CONFLICT") } });
  });

  it("answers every not-found code with the same bytes (missing and foreign look alike)", async () => {
    const bodies = await Promise.all(
      ["MATCH_NOT_FOUND", "RUN_NOT_FOUND", "IMPORT_NOT_FOUND", "ANOMALY_NOT_FOUND", "SESSION_NOT_FOUND"].map(async (code) => {
        const response = errorResponse(code);
        return `${String(response.status)} ${await response.text()}`;
      }),
    );
    const uniform = notFoundResponse();
    const expected = `404 ${await uniform.text()}`;
    expect(new Set(bodies)).toEqual(new Set([expected]));
    expect(expected).toContain('"code":"NOT_FOUND"');
  });

  it("returns 400 with issue codes and field paths only", async () => {
    const response = validationErrorResponse([
      { path: "reason", code: "REASON_INVALID", message: "contract message" },
      { path: "expectedRunVersion", code: "TOO_SMALL", message: "Too small: expected number to be >=0" },
    ]);
    expect(response.status).toBe(400);
    expect(await bodyOf(response)).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        message: codeMessage("VALIDATION_FAILED"),
        issues: [
          { path: "reason", code: "REASON_INVALID", message: codeMessage("REASON_INVALID") },
          { path: "expectedRunVersion", code: "TOO_SMALL", message: "Too small: expected number to be >=0" },
        ],
      },
    });
  });

  it("hides internal codes behind a generic 500 without details", async () => {
    const response = errorResponse("IMPORT_INTERNAL_ERROR");
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: { code: "INTERNAL_ERROR", message: codeMessage("INTERNAL_ERROR") } });
    expect(text).not.toMatch(/IMPORT_INTERNAL_ERROR|stack|at .*\.ts/);
  });

  it("sets Retry-After on 429 when given", () => {
    const response = errorResponse("RATE_LIMIT_EXCEEDED", { retryAfterSeconds: 12 });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
  });
});
