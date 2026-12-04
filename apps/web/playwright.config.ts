import { defineConfig, devices } from "@playwright/test";

/*
 * Playwright E2E suite of the Web_App (Requirements 18.5, 12.5, 10.12, 11.14).
 *
 * Runs against the local production build: `webServer` starts the Next.js
 * standalone server (`scripts/start-standalone.mjs`) with AI_MODE=simulated,
 * so explanations come from the Mock_LLM_Provider and carry the "Simulated AI"
 * label. Build first (`npm run build`); `npm run verify` runs the build gate
 * before the E2E gate. The browser is Chromium, installed once with
 * `npx playwright install chromium`.
 *
 * Determinism: one worker, no retries, tests run in file order. Each test gets
 * a fresh browser context, so a fresh Demo_Session cookie.
 *
 * Network: the server binds to 127.0.0.1 only, and `e2e/support/fixtures.ts`
 * aborts and records every browser request to a non-local host (the test then
 * fails). The test process itself installs the Node.js network guard of
 * `test/support/network-guard.ts`.
 */

/** Fixed local port of the E2E server; `reuseExistingServer: false` fails fast when it is taken. */
const PORT = 3210;
const HOST = "127.0.0.1";
const BASE_URL = `http://${HOST}:${String(PORT)}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    acceptDownloads: true,
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node scripts/start-standalone.mjs",
    // A static sample file: answers once the server listens, without creating a Demo_Session.
    url: `${BASE_URL}/samples/bank.csv`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      // start-standalone.mjs binds to 127.0.0.1 by default; set explicitly so a developer's shell cannot widen it.
      FISCALBRIDGE_BIND_HOST: HOST,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      AI_MODE: "simulated",
      // Real AI stays off regardless of the developer's shell environment.
      AI_REAL_PROVIDER_ENABLED: "false",
    },
  },
});
