import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { DemoMovementRef } from "../../../scripts/demo-generator/demo-data.mjs";
import { csvObjects } from "./support/csv";
import {
  EXPECTED_EXPORT_COLUMNS,
  MANIFEST,
  applyDecisions,
  expectedExportRows,
  movementStatusOf,
  refKey,
  type MatchStatus,
  type ModelDecision,
  type ModelMatch,
} from "./support/expected-export";
import { expect, test } from "./support/fixtures";

/*
 * Main-flow E2E test (Requirements 18.5, 12.5, 10.12, 11.13, 11.14, 9.6, 13.1, 13.4).
 *
 * Production build, AI_MODE=simulated (playwright.config.ts):
 *   landing → "Try instant demo" (dashboard figures visible within 5 s of the
 *   click) → anomaly center → explanation of an Amount_Difference anomaly with
 *   the "Simulated AI" label → approve one match, reject another, reverse an
 *   auto-reconciled one (with the confirmation step) → export.
 * The downloaded CSV must equal, cell by cell, the rows derived from the
 * Expected_Results_Manifest with those three decisions applied
 * (`support/expected-export.ts`); the JSON export must carry the decisions.
 *
 * Elements are found through roles, i18n texts (src/i18n/en.json) and
 * data-testid / data-* attributes, never CSS classes.
 */

const MESSAGES = JSON.parse(readFileSync(new URL("../src/i18n/en.json", import.meta.url), "utf8")) as Readonly<Record<string, string>>;

function message(key: string): string {
  const text = MESSAGES[key];
  if (text === undefined) throw new Error(`missing message ${key}`);
  return text;
}

/** Requirement 12.5: from the click until the dashboard figures are visible. */
const DEMO_TO_DASHBOARD_LIMIT_MS = 5_000;

/** Decisions of the flow, by manifest case (Expected_Results_Manifest `caseId`). */
const APPROVE_CASE = "R4-01"; // R4_AMOUNT_DIFFERENCE, Pending_Review, no sibling match
const REJECT_CASE = "R3-01"; // R3_AMOUNT_DATE, Pending_Review, no sibling match
const REVERSE_CASE = "R1-01"; // R1_EXACT, Auto_Reconciled

interface MovementRowView {
  readonly source: "bank" | "ledger";
  readonly movementId: string;
  readonly externalId?: string;
}

interface MatchRowView {
  readonly matchId: string;
  readonly ruleId: string;
  readonly status: MatchStatus;
  readonly bankMovementId: string;
  readonly ledgerMovementId: string;
}

interface PageView<Row> {
  readonly page: { readonly rows: readonly Row[]; readonly totalPages: number };
}

/** Same-origin GET from the page, so the Demo_Session cookie is sent exactly as the app sends it. */
async function getJson<T>(page: Page, path: string): Promise<T> {
  const answer = await page.evaluate(async (url) => {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    return { status: response.status, body: (await response.json()) as unknown };
  }, path);
  expect(answer.status, `GET ${path}`).toBe(200);
  return answer.body as T;
}

function manifestMatch(caseId: string) {
  const found = MANIFEST.matches.filter((match) => match.caseId === caseId);
  if (found.length !== 1 || found[0] === undefined) throw new Error(`manifest case ${caseId} must have exactly one match`);
  return found[0];
}

test("landing → instant demo → anomalies → simulated explanation → approve, reject, reverse → export", async ({ page }) => {
  // ---------------------------------------------------------------- landing
  await page.goto("/");
  await expect(page.getByTestId("landing-notice")).toHaveText(message("notice.synthetic"));
  await expect(page.getByTestId("synthetic-notice")).toHaveText(message("notice.synthetic"));
  await expect(page.getByTestId("simulated-ai-banner")).toHaveText(message("banner.simulatedAi"));

  // ---------------------------------------------------------------- instant demo (Requirement 12.5)
  const currencies = [...new Set(MANIFEST.movements.map((movement) => movement.signedAmount.currency))].sort();
  const countOf = (source: "bank" | "ledger", currency: string): number =>
    MANIFEST.movements.filter((movement) => movement.source === source && movement.signedAmount.currency === currency).length;
  const firstCurrency = currencies[0];
  if (firstCurrency === undefined) throw new Error("manifest has no movements");

  const demoResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/demo");
  const tryDemo = page.getByRole("button", { name: message("landing.tryDemo") });
  await expect(tryDemo).toBeEnabled();
  const clickedAt = performance.now();
  await tryDemo.click();
  await page.waitForURL("**/dashboard");
  await expect(page.locator(`[data-testid="currency-card"][data-currency="${firstCurrency}"]`).getByTestId("bank-count")).toHaveText(
    String(countOf("bank", firstCurrency)),
  );
  const demoToDashboardMs = Math.round(performance.now() - clickedAt);
  test.info().annotations.push({ type: "demo-to-dashboard-ms", description: String(demoToDashboardMs) });
  console.log(`Instant demo: dashboard figures visible ${String(demoToDashboardMs)} ms after the click (limit ${String(DEMO_TO_DASHBOARD_LIMIT_MS)} ms).`);
  expect(demoToDashboardMs).toBeLessThanOrEqual(DEMO_TO_DASHBOARD_LIMIT_MS);

  const demo = (await (await demoResponse).json()) as { readonly runId: string; readonly runVersion: number };
  expect(demo.runVersion).toBe(0);
  const runId = demo.runId;
  for (const currency of currencies) {
    const card = page.locator(`[data-testid="currency-card"][data-currency="${currency}"]`);
    await expect(card.getByTestId("bank-count")).toHaveText(String(countOf("bank", currency)));
    await expect(card.getByTestId("ledger-count")).toHaveText(String(countOf("ledger", currency)));
  }

  // ---------------------------------------------------------------- IDs assigned by the app
  // Movement_IDs by source + External_ID (unique per file in the manifest).
  const movementIds = new Map<string, string>();
  const refsById = new Map<string, string>();
  const byExternalId = new Map(MANIFEST.movements.map((movement) => [`${movement.source}|${movement.externalId}`, refKey(movement)]));
  for (let pageNumber = 1; ; pageNumber += 1) {
    const view = await getJson<PageView<MovementRowView>>(page, `/api/runs/${encodeURIComponent(runId)}/movements?page=${String(pageNumber)}`);
    for (const row of view.page.rows) {
      const key = byExternalId.get(`${row.source}|${row.externalId ?? ""}`);
      if (key === undefined) throw new Error(`movement ${row.movementId} is not in the manifest`);
      movementIds.set(key, row.movementId);
      refsById.set(row.movementId, key);
    }
    if (pageNumber >= view.page.totalPages) break;
  }
  expect(movementIds.size, "accepted movements").toBe(MANIFEST.movements.length);

  // Match IDs by rule + movement pair; the app's matches must be exactly the manifest's.
  const matchView = await getJson<PageView<MatchRowView>>(page, `/api/runs/${encodeURIComponent(runId)}/matches`);
  expect(matchView.page.totalPages).toBe(1);
  const appMatches = new Map(
    matchView.page.rows.map((row) => [`${row.ruleId}|${refsById.get(row.bankMovementId) ?? "?"}|${refsById.get(row.ledgerMovementId) ?? "?"}`, row]),
  );
  const pairKey = (ruleId: string, bank: DemoMovementRef, ledger: DemoMovementRef): string => `${ruleId}|${refKey(bank)}|${refKey(ledger)}`;
  const initialMatches: ModelMatch[] = MANIFEST.matches.map((match) => {
    const row = appMatches.get(pairKey(match.ruleId, match.bank, match.ledger));
    if (row === undefined) throw new Error(`manifest match ${match.caseId} ${match.ruleId} is not in the run`);
    expect(row.status, `status of ${match.caseId} ${match.ruleId}`).toBe(match.status);
    return {
      matchId: row.matchId,
      ruleId: match.ruleId,
      status: match.status as MatchStatus,
      bank: refKey(match.bank),
      ledger: refKey(match.ledger),
      amountDifference: match.amountDifference,
    };
  });
  expect(appMatches.size, "matches of the run").toBe(MANIFEST.matches.length);
  const matchIdOf = (caseId: string): string => {
    const match = manifestMatch(caseId);
    const found = initialMatches.find((candidate) => candidate.bank === refKey(match.bank) && candidate.ledger === refKey(match.ledger) && candidate.ruleId === match.ruleId);
    if (found === undefined) throw new Error(`no match for case ${caseId}`);
    return found.matchId;
  };
  const approveId = matchIdOf(APPROVE_CASE);
  const rejectId = matchIdOf(REJECT_CASE);
  const reverseId = matchIdOf(REVERSE_CASE);

  // ---------------------------------------------------------------- anomaly center
  await page.getByRole("navigation", { name: message("nav.label") }).getByRole("link", { name: message("nav.anomalies"), exact: true }).click();
  await page.waitForURL("**/anomalies");
  await expect(page.getByRole("heading", { level: 1, name: message("anomalies.title") })).toBeVisible();
  const typeFilter = page.getByRole("navigation", { name: message("anomalies.filterLabel") });
  for (const [type, count] of Object.entries(MANIFEST.counts.anomaliesByType)) {
    await expect(typeFilter.locator(`a[data-anomaly-type="${type}"]`), `count of ${type}`).toContainText(String(count));
  }
  const totalAnomalies = Object.values(MANIFEST.counts.anomaliesByType).reduce((sum, count) => sum + count, 0);
  await expect(page.locator("article[data-anomaly-id]")).toHaveCount(totalAnomalies);

  // ---------------------------------------------------------------- explanation (Requirements 10.12, 11.14)
  const approveCase = manifestMatch(APPROVE_CASE);
  const approveBankId = movementIds.get(refKey(approveCase.bank)) ?? "";
  const amountDifferenceCard = page.locator('section[data-anomaly-group="Amount_Difference"] article').filter({ hasText: approveBankId });
  await expect(amountDifferenceCard).toHaveCount(1);
  await amountDifferenceCard.getByTestId("explain-link").click();
  await page.waitForURL((url) => url.pathname === `/matches/${encodeURIComponent(approveId)}` && url.searchParams.has("anomaly"));
  await expect(page.getByTestId("simulated-ai-banner")).toHaveText(message("banner.simulatedAi"));

  const panel = page.getByTestId("explanation-panel");
  await panel.getByTestId("explain-button").click();
  const result = panel.getByTestId("explanation-result");
  await expect(result).toBeVisible();
  await expect(result).toHaveAttribute("data-source", "Simulated_AI");
  await expect(result.getByTestId("explanation-source")).toHaveText(message("explanationSource.Simulated_AI"));
  await expect(result.getByTestId("explanation-fallback")).toHaveCount(0);
  const facts = result.getByTestId("explanation-facts");
  const hypotheses = result.getByTestId("explanation-hypotheses");
  const recommendations = result.getByTestId("explanation-recommendations");
  await expect(facts.getByRole("heading", { name: message("explanation.facts") })).toBeVisible();
  await expect(hypotheses.getByRole("heading", { name: message("explanation.hypotheses") })).toBeVisible();
  await expect(recommendations.getByRole("heading", { name: message("explanation.recommendations") })).toBeVisible();
  // Visually separate sections: none contains another.
  await expect(facts.getByTestId("explanation-hypotheses")).toHaveCount(0);
  await expect(facts.getByTestId("explanation-recommendations")).toHaveCount(0);
  await expect(hypotheses.getByTestId("explanation-facts")).toHaveCount(0);
  await expect(hypotheses.getByTestId("explanation-uncertainty")).toBeVisible();
  // Explanations never change a match (Requirement 10.8).
  const summaryStatus = page.locator('section[aria-labelledby="summary-title"] [data-status-kind="match"]');
  await expect(summaryStatus).toHaveAttribute("data-status", "Pending_Review");

  // ---------------------------------------------------------------- approve (from the match detail screen)
  const decisions: ModelDecision[] = [];
  const decisionSection = page.locator("#decision");
  const selectedStatus = decisionSection.locator('[data-status-kind="match"]').first();

  await page.getByTestId("match-review-link").click();
  await page.waitForURL((url) => url.pathname === "/review" && url.searchParams.get("match") === approveId);
  await expect(selectedStatus).toHaveAttribute("data-status", "Pending_Review");
  await decisionSection.getByLabel(message("review.reason")).fill("E2E: the amount difference is an accepted bank charge.");
  await decisionSection.getByRole("button", { name: message("review.approve") }).click();
  await expect(decisionSection.getByTestId("decision-success")).toHaveAttribute("data-decision", "approve");
  await expect(selectedStatus).toHaveAttribute("data-status", "Manually_Reconciled");
  decisions.push({ kind: "approve", matchId: approveId });

  // ---------------------------------------------------------------- reject (choose another pending match)
  await page.locator(`li[data-match-id="${rejectId}"]`).getByTestId("review-select").click();
  await page.waitForURL((url) => url.searchParams.get("match") === rejectId);
  await expect(selectedStatus).toHaveAttribute("data-status", "Pending_Review");
  // A newly selected match starts with an empty form, without the previous outcome.
  await expect(decisionSection.getByLabel(message("review.reason"))).toHaveValue("");
  await expect(decisionSection.getByTestId("decision-success")).toHaveCount(0);
  await decisionSection.getByLabel(message("review.reason")).fill("E2E: amount and date agree by chance; different counterparties.");
  await decisionSection.getByRole("button", { name: message("review.reject") }).click();
  await expect(decisionSection.getByTestId("decision-success")).toHaveAttribute("data-decision", "reject");
  await expect(selectedStatus).toHaveAttribute("data-status", "Rejected");
  decisions.push({ kind: "reject", matchId: rejectId });

  // ---------------------------------------------------------------- reverse (with the confirmation step, Requirement 9.6)
  await page.getByTestId("review-view-reconciled").click();
  await page.waitForURL((url) => url.pathname === "/review" && url.searchParams.get("view") === "reconciled");
  await page.locator(`li[data-match-id="${reverseId}"]`).getByTestId("review-select").click();
  await page.waitForURL((url) => url.searchParams.get("match") === reverseId);
  await expect(selectedStatus).toHaveAttribute("data-status", "Auto_Reconciled");
  await expect(decisionSection.getByLabel(message("review.reason"))).toHaveValue("");
  await decisionSection.getByLabel(message("review.reason")).fill("E2E: the bank reversed this payment.");
  await decisionSection.getByRole("button", { name: message("review.reverse") }).click();
  const confirmation = decisionSection.getByRole("alertdialog", { name: message("review.confirmTitle") });
  await expect(confirmation).toBeVisible();
  // Nothing is sent before the confirmation.
  await expect(selectedStatus).toHaveAttribute("data-status", "Auto_Reconciled");
  await confirmation.getByRole("button", { name: message("review.confirmReverse") }).click();
  await expect(decisionSection.getByTestId("decision-success")).toHaveAttribute("data-decision", "reverse");
  await expect(selectedStatus).toHaveAttribute("data-status", "Reversed");
  decisions.push({ kind: "reverse", matchId: reverseId });

  // ---------------------------------------------------------------- export (Requirements 13.1, 13.4)
  await page.getByRole("navigation", { name: message("nav.label") }).getByRole("link", { name: message("nav.export"), exact: true }).click();
  await page.waitForURL("**/export");

  const csvDownload = page.waitForEvent("download");
  await page.getByRole("link", { name: message("export.csv") }).click();
  const csvFile = await csvDownload;
  expect(csvFile.suggestedFilename()).toBe(`${runId}-reconciliation.csv`);
  const csvText = await readFile(await csvFile.path(), "utf8");

  const finalMatches = applyDecisions(initialMatches, decisions);
  const expectedRows = expectedExportRows({ movementIds, matches: finalMatches, decisions });
  expect(csvText.startsWith(`${EXPECTED_EXPORT_COLUMNS.join(",")}\r\n`), "CSV header row with CRLF").toBe(true);
  expect(csvText.endsWith("\r\n"), "CSV ends with CRLF").toBe(true);
  const exported = csvObjects(csvText);
  expect(exported.header).toEqual([...EXPECTED_EXPORT_COLUMNS]);
  expect(exported.rows, "export rows against the manifest with the decisions applied").toEqual(expectedRows);

  // The three decisions changed exactly the statuses they should (spot check of the oracle itself).
  const statusOf = (caseId: string, side: "bank" | "ledger"): string => movementStatusOf(refKey(manifestMatch(caseId)[side]), finalMatches);
  expect([statusOf(APPROVE_CASE, "bank"), statusOf(APPROVE_CASE, "ledger")]).toEqual(["Manually_Reconciled", "Manually_Reconciled"]);
  expect([statusOf(REJECT_CASE, "bank"), statusOf(REJECT_CASE, "ledger")]).toEqual(["Unmatched", "Unmatched"]);
  expect([statusOf(REVERSE_CASE, "bank"), statusOf(REVERSE_CASE, "ledger")]).toEqual(["Unmatched", "Unmatched"]);

  const jsonDownload = page.waitForEvent("download");
  await page.getByRole("link", { name: message("export.json") }).click();
  const jsonFile = await jsonDownload;
  expect(jsonFile.suggestedFilename()).toBe(`${runId}-reconciliation.json`);
  const exportJson = JSON.parse(await readFile(await jsonFile.path(), "utf8")) as {
    readonly run: {
      readonly runId: string;
      readonly runVersion: number;
      readonly result: { readonly matches: readonly { readonly matchId: string; readonly status: string }[] };
    };
    readonly manualDecisions: readonly { readonly kind: string; readonly matchId?: string }[];
  };
  expect(exportJson.run.runId).toBe(runId);
  expect(exportJson.run.runVersion).toBe(decisions.length);
  expect(exportJson.manualDecisions.map((decision) => ({ kind: decision.kind, matchId: decision.matchId }))).toEqual(decisions);
  expect(
    Object.fromEntries(exportJson.run.result.matches.map((match) => [match.matchId, match.status])),
    "JSON match statuses",
  ).toEqual(Object.fromEntries(finalMatches.map((match) => [match.matchId, match.status])));
});
