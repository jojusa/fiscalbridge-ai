import { test as base, expect } from "@playwright/test";
import { installNetworkGuard, isLocalHost } from "../../test/support/network-guard";

/*
 * Shared Playwright fixtures of the E2E suite.
 *
 * `networkGuard` (automatic, every test): tests never open network connections
 * to non-local hosts (tech steering, Requirement 10.19).
 *   - Browser: a context route sees every request of every page. Requests to a
 *     host other than localhost, 127.0.0.0/8 or ::1 are aborted and recorded.
 *   - Test process: the Node.js guard of `test/support/network-guard.ts`
 *     blocks and records non-local connections made by the test code.
 * After the test body, both records must be empty, so an attempt fails the
 * test even when the page swallows the aborted request.
 */

interface Fixtures {
  readonly networkGuard: { readonly blockedBrowserRequests: readonly string[] };
}

export const test = base.extend<Fixtures>({
  networkGuard: [
    async ({ context }, use) => {
      const blocked: string[] = [];
      await context.route("**/*", async (route) => {
        const url = route.request().url();
        const { protocol, hostname } = new URL(url);
        if ((protocol === "http:" || protocol === "https:" || protocol === "ws:" || protocol === "wss:") && !isLocalHost(hostname)) {
          blocked.push(url);
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });
      const nodeGuard = installNetworkGuard();
      try {
        await use({ blockedBrowserRequests: blocked });
      } finally {
        nodeGuard.uninstall();
      }
      expect(blocked, "browser requests to non-local hosts").toEqual([]);
      expect(nodeGuard.takeViolations(), "test-process connections to non-local hosts").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
