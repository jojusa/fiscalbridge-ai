import "server-only";

import { getAppContainer, type AppContainer } from "../composition";
import { createRateLimiter, type RateLimiter } from "./rate-limit";

/*
 * Process-wide state of the HTTP boundary: the proxy token and the rate
 * limiter. Like the composition root, it lives on `globalThis` under a
 * `Symbol.for` key. Next.js 16 runs `proxy.ts` in the same Node.js process as
 * the route handlers (the Node.js runtime is the proxy default), but bundles
 * them separately, so module-level variables would not be shared while
 * `globalThis` is.
 */

export interface HttpRuntime {
  /** Random per-process token that proves a request header was set by the proxy. */
  readonly proxyToken: string;
  readonly limiter: RateLimiter;
}

/** Builds the HTTP runtime from the container's ports (randomness and time enter only through them). */
export function createHttpRuntime(container: Pick<AppContainer, "ids" | "clock">): HttpRuntime {
  return Object.freeze({
    // 256 random bits from the ID_Generator_Port.
    proxyToken: container.ids.sessionId(),
    limiter: createRateLimiter({ nowMs: () => Date.parse(container.clock.nowUtc()) }),
  });
}

/** `globalThis` key of the HTTP runtime (tests install their own runtime under it). */
export const RUNTIME_KEY = Symbol.for("fiscalbridge.web.httpRuntime");

type RuntimeHolder = { [RUNTIME_KEY]?: HttpRuntime };

/** The process-wide HTTP runtime, created on first use from the process container. */
export function getHttpRuntime(): HttpRuntime {
  const holder = globalThis as unknown as RuntimeHolder;
  let runtime = holder[RUNTIME_KEY];
  if (runtime === undefined) {
    runtime = createHttpRuntime(getAppContainer());
    holder[RUNTIME_KEY] = runtime;
  }
  return runtime;
}
