/*
 * Cross-site request forgery defence of the HTTP_API (FB-SEC-01; design §6).
 *
 * The session cookie is SameSite=Lax, so other sites cannot send it on POST
 * subrequests. SameSite does not cover same-site, cross-origin pages (another
 * port on the same host, a sibling subdomain), so every state-changing request
 * (any method except GET, HEAD and OPTIONS) is also checked here:
 *
 *   - `Sec-Fetch-Site` present and neither `same-origin` nor `none` → rejected
 *   - `Origin` present and not the origin of this request's `Host` → rejected
 *     (`Origin: null`, sent by sandboxed frames and some redirects, is rejected)
 *   - neither header: a non-browser client, which holds no victim's cookie → allowed
 *
 * Browsers always send `Origin` on cross-origin POST requests and
 * `Sec-Fetch-Site` on every request, and page scripts cannot forge either.
 * Rejected requests answer 403 CROSS_SITE_REQUEST_REJECTED before any session
 * is created or touched.
 */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
const ALLOWED_FETCH_SITES: ReadonlySet<string> = new Set(["same-origin", "none"]);
/** True for methods that must not change state. */
export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}
/** The `host[:port]` of an `Origin` header value, lowercase, or undefined when it is not an http(s) origin. */
function originHost(origin: string): string | undefined {
  if (!URL.canParse(origin)) return undefined;
  const url = new URL(origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  return url.host.toLowerCase();
}
/** True when `request` may change state: a safe method, or no sign of a cross-site browser request. */
export function isSameOriginRequest(request: Pick<Request, "method" | "url" | "headers">): boolean {
  if (isSafeMethod(request.method)) return true;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && !ALLOWED_FETCH_SITES.has(fetchSite.trim().toLowerCase())) return false;
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  const expected = (request.headers.get("host") ?? new URL(request.url).host).trim().toLowerCase();
  return originHost(origin.trim()) === expected;
}
