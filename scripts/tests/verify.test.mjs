// Focused tests for the verification gate orchestrator (task 14.3). The runner is a fake:
// these tests never execute a real gate.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GATE_STEPS, preflightStep, referencedFiles, runGate } from "../verify.mjs";

const EXPECTED_ORDER = [
  "dep-rules",
  "typecheck",
  "lint",
  "build",
  "unit",
  "tooling",
  "prop",
  "int",
  "portability",
  "security",
  "e2e",
  "bench",
  "audit",
  "secrets",
  "license",
  "inventory",
  "examples",
];

function healthyEnv(overrides = {}) {
  return {
    rootScripts: new Map(GATE_STEPS.filter((step) => step.script !== undefined).map((step) => [step.script, `node scripts/${step.script}.mjs`])),
    fileExists: () => true,
    workspaceScripts: () => new Map([["lint", "eslint ."]]),
    securityTestFiles: ["apps/web/src/server/http/security-headers.test.ts"],
    toolingTests: ["scripts/tests/verify.test.mjs"],
    ...overrides,
  };
}

function clock() {
  let now = 1_000;
  return () => {
    now += 5;
    return now;
  };
}

describe("gate plan", () => {
  it("runs the gates in the order of the design", () => {
    expect(GATE_STEPS.map((step) => step.id)).toEqual(EXPECTED_ORDER);
  });

  it("extracts referenced file paths from a script body", () => {
    const body = 'depcruise "{packages,apps}/**/*.{ts,js}" --config .dependency-cruiser.cjs && node scripts/scan-forbidden-apis.mjs';
    expect(referencedFiles(body)).toEqual([".dependency-cruiser.cjs", "scripts/scan-forbidden-apis.mjs"]);
  });
});

describe("preflight", () => {
  const lint = GATE_STEPS.find((step) => step.id === "lint");

  it("fails a gate whose script is missing from package.json", () => {
    const check = preflightStep(lint, healthyEnv({ rootScripts: new Map() }));
    expect(check.ok).toBe(false);
    expect(check.problems).toContain('package.json has no script "lint"');
  });

  it("fails a gate whose script references a missing file", () => {
    const check = preflightStep(lint, healthyEnv({ fileExists: () => false, rootScripts: new Map([["lint", "node scripts/lint-helper.mjs"]]) }));
    expect(check.problems).toEqual(['script "lint" references missing file scripts/lint-helper.mjs']);
  });

  it("checks the script of the workspace named by a nested npm run", () => {
    const e2e = GATE_STEPS.find((step) => step.id === "e2e");
    const env = healthyEnv({
      rootScripts: new Map([["test:e2e", "npm run test:e2e --workspace=apps/web"]]),
      workspaceScripts: () => new Map(),
    });
    expect(preflightStep(e2e, env).problems).toEqual(['workspace apps/web has no script "test:e2e"']);
  });

  it("fails the security suite when no security test files exist", () => {
    const security = GATE_STEPS.find((step) => step.id === "security");
    expect(preflightStep(security, healthyEnv({ securityTestFiles: [] })).ok).toBe(false);
    expect(preflightStep(security, healthyEnv()).ok).toBe(true);
  });

  it("fails the tooling step when its config or its tests are missing", () => {
    const tooling = GATE_STEPS.find((step) => step.id === "tooling");
    expect(preflightStep(tooling, healthyEnv({ toolingTests: [] })).ok).toBe(false);
    expect(preflightStep(tooling, healthyEnv({ fileExists: (path) => path !== "scripts/vitest.tooling.config.mjs" })).ok).toBe(false);
  });
});

describe("gate run", () => {
  const roots = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function workspace() {
    const root = mkdtempSync(join(tmpdir(), "fb-verify-"));
    roots.push(root);
    return root;
  }

  function fakeRunner(failingCommand) {
    const calls = [];
    const runner = async (command, { logPath }) => {
      calls.push(command);
      writeFileSync(logPath, `output of ${command}\n`);
      return command === failingCommand ? { exitCode: 1 } : { exitCode: 0 };
    };
    return { calls, runner };
  }

  it("plans without executing anything in dry-run mode", async () => {
    const root = workspace();
    const runner = fakeRunner();
    const result = await runGate({ root, steps: GATE_STEPS, env: healthyEnv(), runCommand: runner.runner, reportDir: join(root, "run"), runId: "t1", dryRun: true, now: clock(), environment: {} });
    expect(result.exitCode).toBe(0);
    expect(result.summary.status).toBe("PLANNED");
    expect(runner.calls).toEqual([]);
    expect(existsSync(join(root, "run", "summary.json"))).toBe(true);
  });

  it("does not run any gate when a mandatory gate is missing", async () => {
    const root = workspace();
    const runner = fakeRunner();
    const env = healthyEnv({ rootScripts: new Map([["dep:check", "node scripts/x.mjs"]]) });
    const result = await runGate({ root, steps: GATE_STEPS, env, runCommand: runner.runner, reportDir: join(root, "run"), runId: "t2", dryRun: false, now: clock(), environment: {} });
    expect(result.exitCode).toBe(1);
    expect(result.summary.preflight.ok).toBe(false);
    expect(runner.calls).toEqual([]);
    expect(result.summary.steps.every((step) => step.status === "NOT_RUN")).toBe(true);
  });

  it("stops at the first failing gate and marks the rest as not run", async () => {
    const root = workspace();
    const runner = fakeRunner("npm run lint");
    const result = await runGate({ root, steps: GATE_STEPS, env: healthyEnv(), runCommand: runner.runner, reportDir: join(root, "run"), runId: "t3", dryRun: false, now: clock(), environment: {} });
    expect(result.exitCode).toBe(1);
    expect(result.summary.status).toBe("FAIL");
    expect(runner.calls).toEqual(["npm run dep:check", "npm run typecheck", "npm run lint"]);
    const statuses = result.summary.steps.map((step) => step.status);
    expect(statuses.slice(0, 3)).toEqual(["PASS", "PASS", "FAIL"]);
    expect(statuses.slice(3).every((status) => status === "NOT_RUN")).toBe(true);
  });

  it("reports PASS only when every gate exits 0 and saves its output", async () => {
    const root = workspace();
    const runner = fakeRunner();
    const result = await runGate({ root, steps: GATE_STEPS, env: healthyEnv(), runCommand: runner.runner, reportDir: join(root, "run"), runId: "t4", dryRun: false, now: clock(), environment: {} });
    expect(result.exitCode).toBe(0);
    expect(result.summary.status).toBe("PASS");
    expect(result.summary.steps.every((step) => step.status === "PASS" && step.log !== null)).toBe(true);
    expect(readFileSync(join(root, "run", "lint.log"), "utf8")).toContain("npm run lint");
  });

  it("treats a runner error as a failure and stops", async () => {
    const root = workspace();
    const runner = async () => ({ exitCode: null, error: "spawn failed" });
    const result = await runGate({ root, steps: GATE_STEPS, env: healthyEnv(), runCommand: runner, reportDir: join(root, "run"), runId: "t5", dryRun: false, now: clock(), environment: {} });
    expect(result.summary.steps[0]?.status).toBe("ERROR");
    expect(result.summary.steps[1]?.status).toBe("NOT_RUN");
    expect(result.exitCode).toBe(1);
  });
});
