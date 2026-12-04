import type { APIResponse, Page, Response } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, test } from "./support/fixtures";
/*
 * Security E2E tests (task 12.12; Requirements 17.5, 17.6, 14.1; FB-SEC-01).
 *
 * Production build with AI_MODE=simulated (playwright.config.ts).
 *
 *   1. Security headers: CSP with frame-ancestors 'none', nosniff and
 *      Referrer-Policy on page, API, static-asset, 404 and error responses.
 *   2. Session cookie: anonymous page visits get no cookie (lazy sessions);
 *      the instant demo sets an HttpOnly, SameSite=Lax, Secure cookie that page
 *      scripts cannot read; a cross-site POST is rejected with 403.
 *   3. XSS corpus: payloads in every text field of a bank and a ledger CSV,
 *      imported through the import screen, reconciled, then shown on every
 *      screen and in a simulated explanation. No payload may execute: an init
 *      script records `window.__xss` writes, dialogs and CSP violation events,
 *      and every record must stay empty. The payload text must appear as
 *      literal text (escaped rendering), so the test does not pass only because
 *      CSP blocked an injected script.
 */
const MESSAGES = JSON.parse(readFileSync(new URL("../src/i18n/en.json", import.meta.url), "utf8")) as Readonly<Record<string, string>>;
function message(key: string): string {
  const text = MESSAGES[key];
  if (text === undefined) throw new Error(`missing message ${key}`);
  return text;
}
// ---------------------------------------------------------------- headers
function expectSecurityHeaders(headers: Readonly<Record<string, string>>, label: string, kind: "page" | "resource"): void {
  const csp = headers["content-security-policy"] ?? "";
  expect(csp, `${label}: CSP`).toContain("frame-ancestors 'none'");
  if (kind === "page") {
    expect(csp, `${label}: page CSP uses a nonce`).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9_-]{22,}' 'strict-dynamic'/);
    expect(csp, `${label}: production CSP has no unsafe-eval`).not.toContain("unsafe-eval");
    expect(csp, `${label}: no unsafe-inline scripts`).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain("object-src 'none'");
  } else {
    expect(csp, `${label}: resource CSP`).toContain("default-src 'none'");
  }
  expect(headers["x-content-type-options"], `${label}: nosniff`).toBe("nosniff");
  expect(headers["referrer-policy"], `${label}: Referrer-Policy`).toBe("strict-origin-when-cross-origin");
  expect(headers["x-frame-options"], `${label}: X-Frame-Options`).toBe("DENY");
  expect(headers["x-powered-by"], `${label}: no X-Powered-By`).toBeUndefined();
}
function headersOf(response: Response | APIResponse | null, label: string): Readonly<Record<string, string>> {
  if (response === null) throw new Error(`${label}: no response`);
  return response.headers();
}
test("security headers on pages, API responses, static assets, 404s and errors", async ({ page, request }) => {
  for (const path of ["/", "/dashboard", "/anomalies", "/import/bank", "/configure", "/export", "/no-such-page"]) {
    const response = await page.goto(path);
    expectSecurityHeaders(headersOf(response, `page ${path}`), `page ${path}`, "page");
  }
  const notFoundPage = await page.goto("/no-such-page");
  expect(notFoundPage?.status()).toBe(404);
  for (const path of ["/api/config/defaults", "/api/runs", "/api/no-such-endpoint", "/api/runs/not-a-run-id"]) {
    const response = await request.get(path);
    const headers = headersOf(response, `api ${path}`);
    expectSecurityHeaders(headers, `api ${path}`, "resource");
    expect(headers["cache-control"], `api ${path}: no-store`).toBe("no-store");
    const text = await response.text();
    expect(text, `api ${path}: no stack trace`).not.toMatch(/\bat [\w.<>]+ \(|\.ts:\d+|node_modules/);
  }
  expect((await request.get("/api/no-such-endpoint")).status()).toBe(404);
  for (const path of ["/samples/bank.csv", "/icon.svg"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expectSecurityHeaders(headersOf(response, `asset ${path}`), `asset ${path}`, "resource");
  }
  // A Next.js client chunk referenced by the landing page.
  await page.goto("/");
  const chunk = await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[src^="/_next/static/"]')?.src ?? "");
  expect(chunk).not.toBe("");
  expectSecurityHeaders(headersOf(await request.get(chunk), "asset chunk"), "asset chunk", "resource");
  const rejected = await request.post("/api/demo", { headers: { Origin: "https://attacker.example", "Sec-Fetch-Site": "cross-site" } });
  expect(rejected.status()).toBe(403);
  expectSecurityHeaders(headersOf(rejected, "403"), "403", "resource");
});
// ---------------------------------------------------------------- cookies and sessions
test("anonymous visits create no session; the demo sets an HttpOnly, SameSite=Lax, Secure cookie; cross-site writes are rejected", async ({ page, context, request }) => {
  for (const path of ["/", "/dashboard", "/reconciled", "/pending", "/anomalies", "/review", "/export", "/import/bank", "/import/ledger", "/configure"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(headersOf(response, path)["set-cookie"], `${path}: no Set-Cookie`).toBeUndefined();
  }
  expect((await context.cookies()).filter((cookie) => cookie.name === "fb_session")).toEqual([]);
  // A cross-site POST cannot start a session or a demo on behalf of the visitor.
  const forged = await request.post("/api/demo", { headers: { Origin: "https://attacker.example" } });
  expect(forged.status()).toBe(403);
  expect(await forged.json()).toMatchObject({ error: { code: "CROSS_SITE_REQUEST_REJECTED" } });
  expect(forged.headers()["set-cookie"]).toBeUndefined();
  await page.goto("/");
  await page.getByRole("button", { name: message("landing.tryDemo") }).click();
  await page.waitForURL("**/dashboard");
  const cookies = (await context.cookies()).filter((cookie) => cookie.name === "fb_session");
  expect(cookies).toHaveLength(1);
  const [cookie] = cookies;
  expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Lax");
  expect(cookie?.secure).toBe(true);
  expect(cookie?.path).toBe("/");
  expect(await page.evaluate(() => document.cookie)).not.toContain("fb_session");
  // Another browser context (another visitor) sees none of this session's data.
  const runs = await page.evaluate(async () => {
    const response = await fetch("/api/runs", { credentials: "same-origin" });
    return (await response.json()) as { runs: { runId: string }[] };
  });
  const runId = runs.runs[0]?.runId ?? "";
  expect(runId).not.toBe("");
  const stranger = await request.get(`/api/runs/${encodeURIComponent(runId)}`, { headers: { Cookie: "" } });
  expect(stranger.status()).toBe(404);
  expect(await stranger.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
});
// ---------------------------------------------------------------- XSS corpus
/** One CSV field, quoted when needed (RFC 4180). */
function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
function csv(rows: readonly (readonly string[])[]): Buffer {
  return Buffer.from(`${rows.map((row) => row.map(field).join(",")).join("\r\n")}\r\n`, "utf8");
}
const PAYLOADS = {
  script: "<script>window.__xss.push('script')</script>",
  img: `<img src=x onerror="window.__xss.push('img')">`,
  svg: `"><svg onload=window.__xss.push('svg')>`,
  iframe: `<iframe srcdoc="<script>parent.__xss.push('iframe')</script>"></iframe>`,
  handler: "<b onmouseover=window.__xss.push('ref')>XSS-004</b>",
  js: "javascript:window.__xss.push('js')",
  template: "{{constructor.constructor('window.__xss.push(1)')()}}",
  polyglot: `'';!--"<XSS>=&{()}`,
  party: "<img src=x onerror=window.__xss.push('party')>",
  amount: "<script>window.__xss.push(9)</script>",
} as const;
const BANK_CSV = csv([
  ["Date", "Transaction ID", "Description", "Reference", "Amount", "Currency"],
  ["2026-01-08", "DEMO-XSS-B1", PAYLOADS.script, "XSS-001", "100.00", "COP"],
  ["2026-01-09", "DEMO-XSS-B2", PAYLOADS.img, "XSS-002", "200.00", "COP"],
  ["2026-01-10", "DEMO-XSS-B3", PAYLOADS.svg, "XSS-003", "300.00", "COP"],
  ["2026-01-11", "DEMO-XSS-B4", PAYLOADS.iframe, PAYLOADS.handler, "400.00", "COP"],
  ["2026-01-12", "DEMO-XSS-B5", PAYLOADS.js, "XSS-005", "500.00", "COP"],
  // Rejected row: its Original_Value is displayed in the Row_Error table.
  ["2026-01-13", "DEMO-XSS-B6", PAYLOADS.polyglot, "XSS-006", PAYLOADS.amount, "COP"],
]);
const LEDGER_CSV = csv([
  ["Posting Date", "ID", "Document Number", "Concept", "Third Party", "Third Party Tax ID", "Debit", "Credit", "Currency"],
  ["2026-01-08", "DEMO-XSS-L1", "XSS-001", PAYLOADS.script, PAYLOADS.party, "DEMO-NIT-XSS-1", "100.00", "", "COP"],
  ["2026-01-09", "DEMO-XSS-L2", "XSS-002", PAYLOADS.template, "Demo XSS Party", "DEMO-NIT-XSS-2", "199.50", "", "COP"],
  ["2026-01-10", "DEMO-XSS-L3", "XSS-003", PAYLOADS.polyglot, "Demo XSS Party", "DEMO-NIT-XSS-3", "300.00", "", "COP"],
  ["2026-01-11", "DEMO-XSS-L4", PAYLOADS.handler, "Payload reference", "Demo XSS Party", "DEMO-NIT-XSS-4", "400.00", "", "COP"],
]);
interface Tripwire {
  readonly dialogs: string[];
}
/** Records script execution by payloads: `window.__xss` pushes, dialogs and CSP violations. */
async function installTripwire(page: Page): Promise<Tripwire> {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await page.addInitScript(() => {
    const target = window as unknown as { __xss: unknown[]; __csp: string[] };
    target.__xss = [];
    target.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      target.__csp.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return { dialogs };
}
async function expectNoExecution(page: Page, tripwire: Tripwire, label: string): Promise<void> {
  // Hover every element that carries text, so an injected onmouseover would fire.
  await page.mouse.move(0, 0);
  const state = await page.evaluate(() => {
    const target = window as unknown as { __xss?: unknown[]; __csp?: string[] };
    // Escaped text may legitimately sit in title, value or data-* attributes; executable ones may not.
    const executable = new Set(["src", "href", "srcdoc", "action", "formaction", "data"]);
    const injected = [...document.querySelectorAll("*")].filter((element) =>
      [...element.attributes].some(
        (attribute) =>
          attribute.name.startsWith("on") ||
          (executable.has(attribute.name) && (attribute.value.includes("__xss") || attribute.value.trim().toLowerCase().startsWith("javascript:"))),
      ),
    );
    return {
      xss: target.__xss ?? ["tripwire missing"],
      csp: target.__csp ?? ["tripwire missing"],
      injected: injected.map((element) => element.outerHTML.slice(0, 120)),
      frames: document.querySelectorAll("iframe, object, embed").length,
    };
  });
  expect(state.xss, `${label}: payload script ran`).toEqual([]);
  expect(state.csp, `${label}: CSP violations (an injected script or style reached the DOM)`).toEqual([]);
  expect(state.injected, `${label}: elements with event-handler attributes`).toEqual([]);
  expect(state.frames, `${label}: injected frames`).toBe(0);
  expect(tripwire.dialogs, `${label}: dialogs`).toEqual([]);
}
async function importThroughScreen(page: Page, source: "bank" | "ledger", bytes: Buffer): Promise<string> {
  await page.goto(`/import/${source}`);
  const proposed = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/imports/propose");
  await page.getByTestId("import-file").setInputFiles({ name: `xss-${source}.csv`, mimeType: "text/csv", buffer: bytes });
  expect((await proposed).status(), `propose ${source}`).toBe(200);
  const submit = page.getByTestId("import-submit");
  await expect(submit).toBeEnabled();
  const imported = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/imports");
  await submit.click();
  const response = await imported;
  expect(response.status(), `import ${source}`).toBe(201);
  await expect(page.getByTestId("import-result")).toBeVisible();
  return ((await response.json()) as { importId: string }).importId;
}
test("XSS payloads in CSV fields render as text and never execute", async ({ page }) => {
  const tripwire = await installTripwire(page);
  const bankImportId = await importThroughScreen(page, "bank", BANK_CSV);
  // The rejected row shows its original amount text, literally.
  const rowErrors = page.getByTestId("row-errors");
  await expect(rowErrors).toContainText(PAYLOADS.amount);
  await expectNoExecution(page, tripwire, "bank import result");
  const ledgerImportId = await importThroughScreen(page, "ledger", LEDGER_CSV);
  await expectNoExecution(page, tripwire, "ledger import result");
  const created = await page.evaluate(
    async (body) => {
      const response = await fetch("/api/runs", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, idempotencyKey: crypto.randomUUID() }),
      });
      return { status: response.status, body: (await response.json()) as { runId: string } };
    },
    { bankImportId, ledgerImportId },
  );
  expect(created.status).toBe(201);
  const runId = created.body.runId;
  for (const path of ["/dashboard", "/reconciled", "/pending", "/anomalies", "/review", "/export"]) {
    await page.goto(path);
    await expect(page.getByTestId("synthetic-notice")).toBeVisible();
    await expectNoExecution(page, tripwire, path);
  }
  // Pending movements show the payload descriptions as text. Only the unreconciled rows are listed
  // here: the XSS-004 pair (payload in the reference) matches under R1_EXACT and is not pending.
  await page.goto("/pending");
  await expect(page.getByText(PAYLOADS.img, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(PAYLOADS.template, { exact: false }).first()).toBeVisible();
  await expectNoExecution(page, tripwire, "/pending payload rows");
  // Match detail of the R1 pair: Original_Values of both movements, payloads as text.
  const matches = await page.evaluate(async (id) => {
    const response = await fetch(`/api/runs/${encodeURIComponent(id)}/matches`, { credentials: "same-origin" });
    return (await response.json()) as { page: { rows: { matchId: string; ruleId: string }[] } };
  }, runId);
  expect(matches.page.rows.length).toBeGreaterThan(0);
  for (const match of matches.page.rows) {
    await page.goto(`/matches/${encodeURIComponent(match.matchId)}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoExecution(page, tripwire, `match ${match.ruleId}`);
  }
  const exact = matches.page.rows.find((row) => row.ruleId === "R1_EXACT");
  expect(exact, "the XSS-001 pair matches under R1_EXACT").toBeDefined();
  await page.goto(`/matches/${encodeURIComponent(exact?.matchId ?? "")}`);
  await expect(page.getByText(PAYLOADS.script, { exact: false }).first()).toBeVisible();
  // The original CSV values (where the third-party payload sits) are in collapsed sections since
  // FB-UX-01: open each one, then read the payload as text.
  for (const summary of await page.locator("details > summary").all()) await summary.click();
  await expect(page.getByText(PAYLOADS.party, { exact: false }).first()).toBeVisible();
  await expectNoExecution(page, tripwire, "match R1 with the original values open");
  // Simulated explanation of an anomaly whose movements carry payloads.
  const anomalies = await page.evaluate(async (id) => {
    const response = await fetch(`/api/runs/${encodeURIComponent(id)}/anomalies`, { credentials: "same-origin" });
    return (await response.json()) as { page: { rows: { anomalyId: string; relatedMatchIds: string[] }[] } };
  }, runId);
  const explained = anomalies.page.rows.find((row) => row.relatedMatchIds.length > 0);
  expect(explained, "an anomaly with a related match").toBeDefined();
  await page.goto(`/matches/${encodeURIComponent(explained?.relatedMatchIds[0] ?? "")}?anomaly=${encodeURIComponent(explained?.anomalyId ?? "")}#explanation`);
  const panel = page.getByTestId("explanation-panel");
  await panel.getByTestId("explain-button").click();
  await expect(panel.getByTestId("explanation-result")).toBeVisible();
  await expectNoExecution(page, tripwire, "explanation");
  // The export download is an attachment, never rendered as a page.
  const exported = await page.request.get(`/api/runs/${encodeURIComponent(runId)}/export?format=csv`);
  expect(exported.status()).toBe(200);
  expect(exported.headers()["content-disposition"]).toMatch(/^attachment;/);
  expectSecurityHeaders(exported.headers(), "export", "resource");
});
