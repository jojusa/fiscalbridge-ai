import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, test } from "./support/fixtures";
import { RUN_SCREENS, STATIC_SCREENS, VIEWPORTS, horizontalOverflow, startDemo } from "./support/screens";

/*
 * Responsive layout and keyboard E2E tests (task 12.13, Requirements 11.11,
 * 11.12): no horizontal page scroll at 375 px and 1440 px, a skip link, every
 * interactive element reachable with Tab and a visible focus indicator on each
 * stop, plus the table behaviors of FB-UX-01 (short identifiers with a copy
 * button for the full one, filters and pagination kept).
 * These tests do not need axe-core. Production build, AI_MODE=simulated.
 */

const MESSAGES = JSON.parse(readFileSync(new URL("../src/i18n/en.json", import.meta.url), "utf8")) as Readonly<Record<string, string>>;

function message(key: string): string {
  const text = MESSAGES[key];
  if (text === undefined) throw new Error(`missing message ${key}`);
  return text;
}

/** Stops of one Tab pass are limited so a broken focus trap fails instead of looping. */
const MAX_TAB_STOPS = 600;

interface FocusStop {
  readonly label: string;
  readonly outlineStyle: string;
  readonly outlineWidthPx: number;
  readonly visible: boolean;
}

/** Describes the focused element and marks it as reached. */
async function describeFocus(page: Page): Promise<FocusStop & { readonly done: boolean }> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return { label: "body", outlineStyle: "none", outlineWidthPx: 0, visible: false, done: true };
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const already = element.getAttribute("data-tab-reached") === "1";
    element.setAttribute("data-tab-reached", "1");
    const name = (element.getAttribute("aria-label") ?? element.textContent).trim().replace(/\s+/g, " ").slice(0, 60);
    return {
      label: `${element.tagName.toLowerCase()} "${name}"`,
      outlineStyle: style.outlineStyle,
      // Computed outline widths are always in px.
      outlineWidthPx: Number.parseFloat(style.outlineWidth),
      visible: rect.width > 0 && rect.height > 0,
      done: already,
    };
  });
}

/** Interactive elements that are rendered and enabled but were never focused by Tab. */
async function unreachedControls(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => {
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex="0"]';
    return [...document.querySelectorAll(selector)]
      .filter((element) => {
        if (element.hasAttribute("disabled") || element.getAttribute("tabindex") === "-1") return false;
        if (!element.checkVisibility()) return false;
        return element.getAttribute("data-tab-reached") !== "1";
      })
      .map((element) => `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent).trim().replace(/\s+/g, " ").slice(0, 60)}"`);
  });
}

async function tabThroughPage(page: Page): Promise<readonly FocusStop[]> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("[data-tab-reached]")) element.removeAttribute("data-tab-reached");
    (document.activeElement as HTMLElement | null)?.blur();
  });
  const stops: FocusStop[] = [];
  for (let index = 0; index < MAX_TAB_STOPS; index += 1) {
    await page.keyboard.press("Tab");
    const stop = await describeFocus(page);
    if (stop.done) break;
    stops.push(stop);
  }
  expect(stops.length, "the Tab pass ended before the limit").toBeLessThan(MAX_TAB_STOPS);
  return stops;
}

for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`${viewportName} viewport (${String(viewport.width)} px)`, () => {
    test.use({ viewport });

    test("no screen scrolls horizontally", async ({ page }) => {
      const demo = await startDemo(page);
      const paths = [
        ...STATIC_SCREENS,
        ...RUN_SCREENS,
        "/anomalies?types=Amount_Difference",
        `/matches/${encodeURIComponent(demo.pendingMatchId)}`,
        `/review?match=${encodeURIComponent(demo.pendingMatchId)}`,
        `/review?view=reconciled&match=${encodeURIComponent(demo.reconciledMatchId)}`,
      ];
      for (const path of paths) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        expect(await horizontalOverflow(page), `horizontal overflow of ${path}`).toBe(0);
      }
    });

    test("the empty states do not scroll horizontally", async ({ page }) => {
      for (const path of RUN_SCREENS) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        expect(await horizontalOverflow(page), `horizontal overflow of ${path}`).toBe(0);
      }
    });

    test("expanded panels do not scroll the page horizontally", async ({ page }) => {
      await startDemo(page);
      await page.goto("/dashboard");
      await page.getByText(message("filters.more"), { exact: true }).click();
      for (const summary of await page.getByText(message("dashboard.timeline.exactFigures")).all()) await summary.click();
      expect(await horizontalOverflow(page)).toBe(0);
    });
  });
}

test.describe("keyboard", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  test("the skip link is the first stop, becomes visible and moves focus into the main content", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: message("a11y.skipToContent") });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    const box = await skip.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(40);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest("main") !== null)).toBe(true);
  });

  const screens: readonly { readonly path: string; readonly needsRun: boolean }[] = [
    { path: "/", needsRun: false },
    { path: "/dashboard", needsRun: true },
    { path: "/anomalies", needsRun: true },
    { path: "/review", needsRun: true },
    { path: "/configure", needsRun: false },
  ];
  for (const screen of screens) {
    test(`${screen.path}: every control is reachable with Tab and shows a focus outline`, async ({ page }) => {
      if (screen.needsRun) await startDemo(page);
      await page.goto(screen.path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      const stops = await tabThroughPage(page);
      expect(stops.length).toBeGreaterThan(10);
      const withoutOutline = stops.filter((stop) => stop.visible && (stop.outlineStyle === "none" || stop.outlineWidthPx < 2)).map((stop) => stop.label);
      expect(withoutOutline, "focus stops without a visible outline").toEqual([]);
      expect(await unreachedControls(page), "controls that Tab never reached").toEqual([]);
    });
  }

  test("the reversal confirmation takes focus and its buttons are reached with Tab, with a visible outline", async ({ page }) => {
    const demo = await startDemo(page);
    await page.goto(`/review?view=reconciled&match=${encodeURIComponent(demo.reconciledMatchId)}`);
    await page.locator("#decision").getByLabel(message("review.reason")).fill("Keyboard test: reversal confirmation.");
    await page.getByTestId("decision-reverse").click();
    const dialog = page.getByRole("alertdialog", { name: message("review.confirmTitle") });
    await expect(dialog).toBeVisible();
    // Focus moves to the dialog title, so the next Tab stops are its two buttons.
    await expect(dialog.getByRole("heading", { name: message("review.confirmTitle") })).toBeFocused();
    for (const name of [message("review.confirmReverse"), message("review.cancel")]) {
      await page.keyboard.press("Tab");
      const button = dialog.getByRole("button", { name });
      await expect(button).toBeFocused();
      const outline = await button.evaluate((element) => ({ style: getComputedStyle(element).outlineStyle, width: Number.parseFloat(getComputedStyle(element).outlineWidth) }));
      expect(outline.style).not.toBe("none");
      expect(outline.width).toBeGreaterThanOrEqual(2);
    }
    // Cancel closes the dialog and returns focus to the button that opened it.
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("decision-reverse")).toBeFocused();
  });
});

test.describe("tables (FB-UX-01)", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  test("rows show a short identifier and the copy button puts the full one on the clipboard", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await startDemo(page);
    await page.goto("/dashboard");
    const row = page.locator("tr[data-movement-id]").first();
    const movementId = (await row.getAttribute("data-movement-id")) ?? "";
    expect(movementId.length).toBeGreaterThan(20);
    // The visible identifier is the External_ID or a short Movement_ID, never the whole hash.
    const chip = row.locator('[data-id-kind="movement"] code');
    await expect(chip).toHaveAttribute("title", movementId);
    const shown = (await chip.innerText()).trim();
    expect(shown.length).toBeLessThan(movementId.length);
    await row.getByTestId("copy-id").click();
    await expect(row.getByRole("status")).toHaveText(message("id.copied"));
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(movementId);
  });

  test("a row keeps to one line of text per cell on a wide screen", async ({ page }) => {
    await startDemo(page);
    await page.goto("/dashboard");
    const heights = await page.locator("tr[data-movement-id]").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    expect(heights.length).toBeGreaterThan(10);
    // A row with up to two badges stays under three text lines (72 px); the old layout wrapped hashes over four lines.
    expect(Math.max(...heights)).toBeLessThanOrEqual(72);
  });

  test("the search filter and the pagination keep working", async ({ page }) => {
    await startDemo(page);
    await page.goto("/dashboard");
    const indicator = page.getByTestId("page-indicator");
    await expect(indicator).toContainText("Page 1 of");
    await page.getByLabel(message("filters.search"), { exact: true }).first().fill("DEMO-TX-000001");
    await page.getByRole("button", { name: message("filters.apply") }).click();
    await expect(page).toHaveURL(/search=DEMO-TX-000001/);
    const rows = page.locator("tr[data-movement-id]");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeLessThan(5);
    await page.getByRole("link", { name: message("table.clearFilters") }).first().click();
    await expect(page).not.toHaveURL(/search=/);
    const next = page.getByRole("link", { name: message("table.next") });
    if ((await next.count()) > 0) {
      await next.first().click();
      await expect(page).toHaveURL(/page=2/);
      await expect(indicator).toContainText("Page 2 of");
    }
  });
});
