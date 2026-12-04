import "server-only";

import { headers } from "next/headers";
import { getHttpRuntime } from "./runtime";
import { readTrustedSession } from "./session";

/**
 * Demo_Session ID of the current page request, as forwarded by the proxy, or
 * undefined when the proxy could not create a session (Max_Active_Sessions
 * reached). Server components use it to call query use cases; pages without a
 * session show their empty state. Reading request headers makes the page
 * dynamic, which the nonce CSP requires anyway.
 */
export async function getPageSessionId(): Promise<string | undefined> {
  return readTrustedSession(await headers(), getHttpRuntime().proxyToken);
}
