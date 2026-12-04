import { testing } from "@fiscalbridge/reconciliation-application";
import { CONTAINER_KEY, createAppContainer, type AppContainer, type AppEnv } from "../composition";
import { createLogger } from "../logger";
import { RUNTIME_KEY, createHttpRuntime, type HttpRuntime } from "./runtime";

/** A container with a deterministic clock and a captured log, for the HTTP boundary tests. */
export interface TestContainer {
  readonly container: AppContainer;
  readonly clock: InstanceType<typeof testing.FixedClock>;
  readonly lines: string[];
}

export function testContainer(options: { readonly env?: AppEnv; readonly maxActiveSessions?: number } = {}): TestContainer {
  const clock = new testing.FixedClock("2026-12-01T08:00:00.000Z");
  const lines: string[] = [];
  const logger = createLogger({
    now: () => clock.nowUtc(),
    write: (line) => {
      lines.push(line);
    },
  });
  const container = createAppContainer({
    env: options.env ?? {},
    clock,
    logger,
    ...(options.maxActiveSessions === undefined ? {} : { capacityLimits: { maxActiveSessions: options.maxActiveSessions } }),
  });
  return { container, clock, lines };
}

export interface InstalledContainer extends TestContainer {
  readonly runtime: HttpRuntime;
  /** Puts back whatever process container and runtime were installed before. */
  restore(): void;
}

/**
 * Installs a test container and HTTP runtime as the process singletons, so the
 * exported route handlers (`app/api/**\/route.ts`) run against it unchanged.
 */
export function installTestContainer(options: Parameters<typeof testContainer>[0] = {}): InstalledContainer {
  const built = testContainer(options);
  const runtime = createHttpRuntime(built.container);
  const holder = globalThis as unknown as Record<symbol, unknown>;
  const previous = [holder[CONTAINER_KEY], holder[RUNTIME_KEY]] as const;
  holder[CONTAINER_KEY] = built.container;
  holder[RUNTIME_KEY] = runtime;
  return {
    ...built,
    runtime,
    restore() {
      for (const [key, value] of [
        [CONTAINER_KEY, previous[0]],
        [RUNTIME_KEY, previous[1]],
      ] as const) {
        if (value === undefined) Reflect.deleteProperty(holder, key);
        else holder[key] = value;
      }
    },
  };
}

/** `name=value` pairs of every Set-Cookie header. */
export function setCookies(headers: Headers): string[] {
  return headers.getSetCookie();
}
