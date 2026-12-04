import type { NextRequest } from "next/server";
import { getAppContainer } from "./server/composition";
import { handleProxyRequest, proxyFailureResponse } from "./server/http/proxy-core";
import { getHttpRuntime } from "./server/http/runtime";

/*
 * Next.js 16 Proxy (the renamed `middleware.ts`; Node.js runtime, the
 * default). Runs before every route, including static files: no `matcher` is
 * exported, so every response gets the security headers (Requirement 17.6).
 * Session and CSP logic live in `server/http/proxy-core.ts`.
 *
 * The Node.js runtime runs the proxy in the same process as the route
 * handlers, so `getAppContainer()` returns the same In_Memory_Adapter. A
 * deployment that runs the proxy elsewhere (an edge platform) is not supported.
 */
export async function proxy(request: NextRequest): Promise<Response> {
  try {
    const container = getAppContainer();
    const runtime = getHttpRuntime();
    return await handleProxyRequest(request, {
      useCases: container.useCases,
      secureCookies: container.secureCookies,
      dev: !container.production,
      proxyToken: runtime.proxyToken,
      newNonce: () => container.ids.sessionId(),
      logger: container.logger,
    });
  } catch {
    try {
      getAppContainer().logger.log({ level: "error", action: "proxy_request", code: "INTERNAL_ERROR" });
    } catch {
      // Logging must never turn a 500 into an unhandled rejection.
    }
    return proxyFailureResponse();
  }
}
