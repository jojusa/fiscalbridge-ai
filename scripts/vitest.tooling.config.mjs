// Vitest project for the repository tooling tests in scripts/tests. The root vitest.config.ts
// only discovers TypeScript tests, so tooling tests use this config. `npm run verify` runs it
// as its tooling step.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  test: {
    name: "tooling",
    environment: "node",
    include: ["scripts/tests/**/*.test.mjs"],
    passWithNoTests: false,
    testTimeout: 30_000,
  },
});
