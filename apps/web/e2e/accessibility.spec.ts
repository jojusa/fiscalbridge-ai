import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { blocking, describe, runAxe } from "./support/axe";
import { expect, test } from "./support/fixtures";
import { RUN_SCREENS, STATIC_SCREENS, VIEWPORTS, startDemo, type DemoScreens } from "./support/screens";

/*
 * Accessibility E2E tests (task 12.13, Requirements 11.11, 11.12): axe-core on
 * every screen at both viewports with zero serious or critical violations, and
 * on the interactive states that add content (explanation result, reversal
 * confirmation, validation message, expanded filter and timeline panels).
 *
 * Moderate and minor findings do not fail the gate; they are listed as test
 * annotations so they stay visible in the report. Production build,
 * AI_MODE=simulated (playwright.config.ts).
 */

const MESSAGES = JSON.parse(readFileSync(new URL("../src/i18n/en.json", import.meta.url), "utf8")) as Readonly<Record<string, string>>;

function message(key: string): string {
  const text = MESSAGES[key];
  if (text === undefined) throw new Error(`missing message ${key}`);
  return text;
}

async function expectNoBlockingViolations(page: Page, label: string): Promise<void> {
  const violations = await runAxe(page);
  const rest = violations.filter((violation) => !blocking(violations).includes(violation));
  if (rest.length > 0) test.info().annotations.push({ type: `axe other: ${label}`, description: rest.map(describe).join("; ") });
  expect(blocking(violations).map(describe), `axe serious or critical violations on ${label}`).toEqual([]);
}

async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  // Fonts and layout settled before axe measures contrast.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`axe, ${viewportName} viewport`, () => {
    test.use({ viewport });

    for (const path of STATIC_SCREENS) {
      test(`${path} has no serious or critical violations`, async ({ page }) => {
        await visit(page, path);
        await expectNoBlockingViolations(page, `${path} (${viewportName})`);
      });
    }

    for (const path of RUN_SCREENS) {
      test(`${path} without a run (empty state) has no serious or critical violations`, async ({ page }) => {
        await visit(page, path);
        await expectNoBlockingViolations(page, `${path} empty (${viewportName})`);
      });
    }

    test.describe("with the instant demo loaded", () => {
      let demo: DemoScreens;
      test.beforeEach(async ({ page }) => {
        demo = await startDemo(page);
      });

      for (const path of RUN_SCREENS) {
        test(`${path} has no serious or critical violations`, async ({ page }) => {
          await visit(page, path);
          await expectNoBlockingViolations(page, `${path} (${viewportName})`);
        });
      }

      test("anomaly center filtered by one type", async ({ page }) => {
        await visit(page, "/anomalies?types=Amount_Difference");
        await expectNoBlockingViolations(page, `/anomalies?types (${viewportName})`);
      });

      test("match detail", async ({ page }) => {
        await visit(page, `/matches/${encodeURIComponent(demo.pendingMatchId)}`);
        await expectNoBlockingViolations(page, `match detail (${viewportName})`);
      });

      test("match detail with an explanation", async ({ page }) => {
        await visit(page, `/matches/${encodeURIComponent(demo.pendingMatchId)}`);
        const panel = page.getByTestId("explanation-panel");
        await panel.getByTestId("explain-button").click();
        await expect(panel.getByTestId("explanation-result")).toBeVisible();
        await expectNoBlockingViolations(page, `explanation (${viewportName})`);
      });

      test("manual review of a pending match, with side-by-side comparison", async ({ page }) => {
        await visit(page, `/review?match=${encodeURIComponent(demo.pendingMatchId)}`);
        await expect(page.getByTestId("match-comparison")).toBeVisible();
        await expectNoBlockingViolations(page, `review pending (${viewportName})`);
      });

      test("manual review with a validation message", async ({ page }) => {
        await visit(page, `/review?match=${encodeURIComponent(demo.pendingMatchId)}`);
        await page.getByTestId("decision-approve").click();
        await expect(page.locator("#decision").getByText(message("review.reasonBlank"))).toBeVisible();
        await expectNoBlockingViolations(page, `review validation (${viewportName})`);
      });

      test("manual review with the reversal confirmation open", async ({ page }) => {
        await visit(page, `/review?view=reconciled&match=${encodeURIComponent(demo.reconciledMatchId)}`);
        await page.locator("#decision").getByLabel(message("review.reason")).fill("Accessibility test: checking the confirmation dialog.");
        await page.getByTestId("decision-reverse").click();
        await expect(page.getByRole("alertdialog", { name: message("review.confirmTitle") })).toBeVisible();
        await expectNoBlockingViolations(page, `review reversal confirmation (${viewportName})`);
      });

      test("dashboard with the filter panel and a timeline table open", async ({ page }) => {
        await visit(page, "/dashboard");
        await page.getByText(message("filters.more"), { exact: true }).click();
        await page.getByText(message("dashboard.timeline.exactFigures")).first().click();
        await expectNoBlockingViolations(page, `dashboard expanded (${viewportName})`);
      });

      test("dashboard with an invalid filter in the address", async ({ page }) => {
        await visit(page, "/dashboard?dateFrom=not-a-date");
        await expectNoBlockingViolations(page, `dashboard query issues (${viewportName})`);
      });
    });
  });
}
