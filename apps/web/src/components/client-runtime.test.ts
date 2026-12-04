import { z } from "zod";
import { describe, expect, it } from "vitest";

/*
 * FB-PACK-PORT-01 regression (found by the XSS E2E test, task 12.12): Zod 4 probes with `Function("")`
 * whether it may build validators at run time. Under the app's CSP (no 'unsafe-eval') that call is
 * blocked and the browser reports a `script-src eval` violation on every page that validates in the
 * browser, which the XSS test reads as an injected script. `jitless` makes Zod skip the probe.
 */
describe("client runtime", () => {
  it("turns on Zod's jitless mode when the client bundle loads", async () => {
    expect(z.config().jitless).not.toBe(true);
    await import("./client-runtime");
    expect(z.config().jitless).toBe(true);
  });
});
