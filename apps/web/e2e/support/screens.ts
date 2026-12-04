import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/*
 * Shared helpers of the accessibility and responsive E2E specs (task 12.13).
 * Elements are found through roles and data-testid attributes, never CSS classes.
 */

/** Screens that do not need a run (they also work with an empty Demo_Session). */
export const STATIC_SCREENS: readonly string[] = ["/", "/import/bank", "/import/ledger", "/configure"];

/** Screens of a run: they show figures once the instant demo has been loaded. */
export const RUN_SCREENS: readonly string[] = ["/dashboard", "/reconciled", "/pending", "/anomalies", "/review", "/export"];

export const VIEWPORTS = {
  mobile: { width: 375, height: 800 },
  desktop: { width: 1440, height: 900 },
} as const;

interface MatchListRow {
  readonly matchId: string;
  readonly status: string;
}

export interface DemoScreens {
  readonly runId: string;
  /** A match that waits for review (approve or reject). */
  readonly pendingMatchId: string;
  /** An auto-reconciled match (can be reversed). */
  readonly reconciledMatchId: string;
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

/** Loads the instant demo into the page's Demo_Session and finds one pending and one reconciled match. */
export async function startDemo(page: Page): Promise<DemoScreens> {
  await page.goto("/");
  const demo = await page.evaluate(async () => {
    const response = await fetch("/api/demo", { method: "POST", credentials: "same-origin" });
    return { status: response.status, body: (await response.json()) as { readonly runId?: string } };
  });
  expect([200, 201], "POST /api/demo").toContain(demo.status);
  const runId = demo.body.runId;
  if (runId === undefined) throw new Error("the demo response has no runId");
  const matches = await getJson<{ readonly page: { readonly rows: readonly MatchListRow[] } }>(page, `/api/runs/${encodeURIComponent(runId)}/matches`);
  const pending = matches.page.rows.find((row) => row.status === "Pending_Review");
  const reconciled = matches.page.rows.find((row) => row.status === "Auto_Reconciled");
  if (pending === undefined || reconciled === undefined) throw new Error("the demo run has no pending or no auto-reconciled match");
  return { runId, pendingMatchId: pending.matchId, reconciledMatchId: reconciled.matchId };
}

/** Horizontal overflow of the page in CSS pixels: 0 when nothing makes the page scroll sideways. */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
}
