"use client";

// Browser-side runtime settings. Rendered once by the root layout; it shows nothing.
//
// Zod 4 checks with `Function("")` whether it may compile validators at run time. The app's
// Content-Security-Policy has no 'unsafe-eval', so the browser blocks that call and reports a
// `script-src eval` violation on every page that validates in the browser. Zod handles the
// error and falls back to plain validation, but the report is noise that hides real violations
// (the XSS E2E test reads it as an injected script). `jitless` makes Zod skip the probe. The
// setting runs when this module loads, before any validation in the browser.
import { z } from "zod";

z.config({ jitless: true });

export function ClientRuntime() {
  return null;
}
