/*
 * Security response headers (Requirement 17.6; design §8, §9; ADR-6).
 *
 * Two Content-Security-Policy variants:
 *   - Page policy (HTML documents): scripts only with the per-request nonce
 *     plus 'strict-dynamic', so the Next.js runtime chunks it loads still run
 *     and any injected inline script does not. Next.js reads the nonce from the
 *     request CSP header and applies it to its own scripts, which requires
 *     dynamic rendering (the root layout calls `connection()`).
 *     `style-src` allows 'unsafe-inline': React renders `style` attributes and
 *     Next.js injects inline styles; a nonce cannot cover style attributes, and
 *     a nonce next to 'unsafe-inline' would disable 'unsafe-inline'. Style
 *     injection cannot run script, so this is the accepted trade-off.
 *     'unsafe-eval' is added outside production only, because React uses
 *     `eval` for development error overlays.
 *     `upgrade-insecure-requests` is omitted: the local production build and
 *     the Docker deployment are served over plain HTTP.
 *   - Resource policy (API JSON, static assets): `default-src 'none'`, so a
 *     response opened directly as a document can load and run nothing.
 *
 * Every response also gets the static headers below. Referrer-Policy is
 * `strict-origin-when-cross-origin`, the value Requirement 17.6 names.
 */

/** Static security headers sent on every response. */
export const STATIC_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
});

/** CSP for API responses and static assets. */
export const RESOURCE_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Characters of a CSP nonce (base64 / base64url grammar of CSP Level 3). */
const NONCE_PATTERN = /^[A-Za-z0-9+/_-]{22,128}={0,2}$/;

export interface PageCspOptions {
  /** True outside production: adds 'unsafe-eval' for React development tooling. */
  readonly dev: boolean;
}

/** CSP for HTML documents with the per-request `nonce`. Throws on a malformed nonce (programmer error). */
export function buildPageCsp(nonce: string, options: PageCspOptions): string {
  if (!NONCE_PATTERN.test(nonce)) throw new TypeError("CSP nonce must be a base64 token of at least 22 characters");
  const scriptSrc = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(options.dev ? ["'unsafe-eval'"] : [])];
  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Sets the static security headers and `csp` on `headers` (replacing earlier values). */
export function applySecurityHeaders(headers: Headers, csp: string): void {
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) headers.set(name, value);
  headers.set("Content-Security-Policy", csp);
}
