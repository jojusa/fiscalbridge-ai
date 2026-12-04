// Focused tests for the Kiro hook runner `scripts/hooks/core-focused-tests.mjs` (task 14.7): it must
// pick the package that was saved, and it must never write a file (a hook that writes files can
// trigger itself).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../lib/common.mjs";
import { CORE_PACKAGES, VITEST_ENTRY, testTargets } from "../hooks/core-focused-tests.mjs";

describe("testTargets", () => {
  it("selects the contracts package for a file of its sources", () => {
    expect(testTargets('{"file":"packages/financial-contracts/src/money.ts"}')).toEqual(["packages/financial-contracts"]);
  });

  it("selects the core package for a Windows path, as JSON escapes it", () => {
    expect(testTargets('{"path":"C:\\\\repo\\\\packages\\\\reconciliation-core\\\\src\\\\rules.ts"}')).toEqual(["packages/reconciliation-core"]);
  });

  it("selects both packages when both files are named, once each and in a fixed order", () => {
    const input = JSON.stringify({ files: ["packages/reconciliation-core/src/a.ts", "packages/financial-contracts/src/b.ts", "packages/reconciliation-core/src/c.ts"] });
    expect(testTargets(input)).toEqual(["packages/financial-contracts", "packages/reconciliation-core"]);
  });

  it("runs both packages when the input does not name a file, instead of running nothing", () => {
    expect(testTargets("")).toEqual(CORE_PACKAGES.map((name) => `packages/${name}`));
    expect(testTargets("not json at all")).toEqual(CORE_PACKAGES.map((name) => `packages/${name}`));
  });

  it("ignores files outside the sources of the two packages", () => {
    // A save of a test fixture or of another package names no package: fall back to both.
    expect(testTargets('{"file":"packages/anomaly-analysis/src/x.ts"}')).toEqual(CORE_PACKAGES.map((name) => `packages/${name}`));
  });
});

describe("runner", () => {
  // Regression: the first version resolved "vitest/vitest.mjs", which the package does not export, and failed on every save.
  it("finds the vitest CLI file that it runs", () => {
    expect(existsSync(VITEST_ENTRY)).toBe(true);
  });
});

describe("hook definitions", () => {
  const read = (name) => JSON.parse(readFileSync(join(REPO_ROOT, ".kiro", "hooks", name), "utf8"));

  it("core-focused-tests runs on save of the core sources and only runs checks", () => {
    const hook = read("core-focused-tests.json").hooks[0];
    expect(hook.trigger).toBe("PostFileSave");
    expect(hook.action.type).toBe("command");
    expect(new RegExp(hook.matcher).test("packages/reconciliation-core/src/engine.ts")).toBe(true);
    expect(new RegExp(hook.matcher).test("packages\\financial-contracts\\src\\money.ts")).toBe(true);
    expect(new RegExp(hook.matcher).test("packages/reconciliation-importers/src/csv.ts")).toBe(false);
    expect(new RegExp(hook.matcher).test("packages/reconciliation-core/dist/index.js")).toBe(false);
  });

  it("forbidden-deps-check runs dep:check when a manifest or the dependency rules change", () => {
    const hook = read("forbidden-deps-check.json").hooks[0];
    expect(hook.trigger).toBe("PostFileSave");
    expect(hook.action.command).toBe("npm run dep:check");
    for (const path of ["package.json", "apps/web/package.json", "packages\\reconciliation-core\\package.json", ".dependency-cruiser.cjs"]) {
      expect(new RegExp(hook.matcher).test(path), path).toBe(true);
    }
    expect(new RegExp(hook.matcher).test("package-lock.json")).toBe(false);
    expect(new RegExp(hook.matcher).test("apps/web/src/package.json.ts")).toBe(false);
  });

  it.each(["core-focused-tests.json", "forbidden-deps-check.json"])("%s writes no file and never starts an agent turn", (name) => {
    const hook = read(name).hooks[0];
    expect(hook.action.type).toBe("command");
    expect(hook.action.command).not.toMatch(/[>]|tee|--update|-u\b|--write|--fix|git /);
    expect(hook.timeout ?? hook.action.timeout).toBeGreaterThan(0);
  });
});
