import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Folders that never contain runnable tests (build output, caches, Kiro metadata).
const ALWAYS_EXCLUDED = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.next/**",
  "**/coverage/**",
  "**/.kiro/**",
];

const PROPERTY_TESTS = "**/*.prop.test.ts";
const INTEGRATION_TESTS = "**/*.int.test.ts";

// `server-only` throws outside the Next.js `react-server` condition; tests of
// apps/web server modules load an empty stand-in instead (see test-support/server-only.ts).
// Only apps/web imports `server-only`, so the alias affects no other package.
const resolve = {
  alias: {
    "server-only": fileURLToPath(new URL("./test-support/server-only.ts", import.meta.url)),
  },
};

// Projects are selected by the root scripts: `vitest run --project unit|prop|int`.
// Globs are relative to the repository root, so `packages/**`, `apps/**`,
// `examples/**`, `test-support/**` and the root `tests/` folder are all covered.
export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        resolve,
        test: {
          name: "unit",
          environment: "node",
          include: ["**/*.test.ts"],
          exclude: [...ALWAYS_EXCLUDED, PROPERTY_TESTS, INTEGRATION_TESTS],
        },
      },
      {
        resolve,
        test: {
          name: "prop",
          environment: "node",
          include: [PROPERTY_TESTS],
          exclude: ALWAYS_EXCLUDED,
          // fast-check runs >= 100 cases per property; allow generous time per test.
          testTimeout: 120_000,
        },
      },
      {
        resolve,
        test: {
          name: "int",
          environment: "node",
          include: [INTEGRATION_TESTS],
          exclude: ALWAYS_EXCLUDED,
          testTimeout: 60_000,
        },
      },
    ],
  },
});
