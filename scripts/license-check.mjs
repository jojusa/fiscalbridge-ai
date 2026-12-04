#!/usr/bin/env node
// npm run license:check: every installed third-party package needs an allowed license, or a
// provisional license with a recorded review in scripts/license-allowlist.json. Packages of
// other platforms are counted but not evaluated. Exit codes: 0 pass, 1 failing packages,
// 2 policy, lockfile or write error.
import { join, relative } from "node:path";
import { REPO_ROOT, isEntryPoint, readJsonFile, toPosix, writeTextFile } from "./lib/common.mjs";
import { PASSING_STATUSES, collectInventory, evaluateInventory, loadPolicy, readLockfile } from "./lib/license-core.mjs";

const POLICY_PATH = join(REPO_ROOT, "scripts", "license-allowlist.json");
const REPORT_PATH = join(REPO_ROOT, "reports", "license", "license-check.json");

export function main() {
  try {
    const policy = loadPolicy(readJsonFile(POLICY_PATH));
    const lock = readLockfile(REPO_ROOT);
    const evaluated = evaluateInventory(collectInventory(REPO_ROOT, lock), policy);
    const installed = evaluated.filter((entry) => entry.installed);
    const notInstalled = evaluated.filter((entry) => !entry.installed);
    const failing = installed.filter((entry) => !PASSING_STATUSES.has(entry.evaluation?.status ?? ""));
    const statusCounts = {};
    for (const entry of installed) {
      const status = entry.evaluation?.status ?? "not-evaluated";
      statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    }
    writeTextFile(
      REPORT_PATH,
      `${JSON.stringify(
        {
          tool: "scripts/license-check.mjs",
          schema: 1,
          generatedAt: new Date().toISOString(),
          policy: "scripts/license-allowlist.json",
          lockfileSha256: lock.sha256,
          installed: installed.length,
          statusCounts,
          notInstalled: notInstalled.map((entry) => `${entry.name}@${entry.version}`),
          failing: failing.map((entry) => ({
            name: entry.name,
            version: entry.version,
            license: entry.license,
            scope: entry.scope,
            kind: entry.kind,
            status: entry.evaluation?.status,
            reason: entry.evaluation?.reason,
          })),
        },
        null,
        2,
      )}\n`,
    );
    for (const entry of failing) {
      console.error(`  fail ${entry.name}@${entry.version} license=${JSON.stringify(entry.license)} status=${entry.evaluation?.status ?? "unknown"}: ${entry.evaluation?.reason ?? ""}`);
    }
    const passing = installed.length - failing.length;
    const summary = `${String(installed.length)} installed package(s), ${String(passing)} passing, ${String(failing.length)} failing; ${String(notInstalled.length)} lockfile entr(y/ies) for other platforms not evaluated; report ${toPosix(relative(REPO_ROOT, REPORT_PATH))}`;
    if (failing.length === 0) {
      console.log(`ok license-check: ${summary}`);
      return 0;
    }
    console.error(`license-check: ${summary}`);
    return 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`license-check: policy or lockfile error: ${message}`);
    return 2;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main();
}
