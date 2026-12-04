#!/usr/bin/env node
// npm run scan:secrets: scans the whole repository (sources, docs, .kiro, reports, fixtures)
// for secret-looking values. Prints locations and fingerprints only, never values.
// Exit codes: 0 no open findings, 1 open findings, 2 scanner or allowlist error.
import { join, relative } from "node:path";
import { REPO_ROOT, isEntryPoint, toPosix } from "./lib/common.mjs";
import { AllowlistError, formatFinding, runSecretsScan } from "./lib/secrets-core.mjs";

const ALLOWLIST_PATH = join(REPO_ROOT, "scripts", "secrets-allowlist.json");
const REPORT_PATH = join(REPO_ROOT, "reports", "secrets", "secrets-scan.json");

export function main() {
  try {
    const result = runSecretsScan({ root: REPO_ROOT, allowlistPath: ALLOWLIST_PATH, reportPath: REPORT_PATH });
    for (const finding of result.open) console.error(`  finding ${formatFinding(finding)}`);
    for (const entry of result.report.staleAllowlistEntries) {
      console.error(`  warning stale allowlist entry ${entry.rule} ${entry.path} fingerprint=${entry.fingerprint.slice(0, 12)}`);
    }
    const { scannedFiles, skippedFiles, allowlistedFindings } = result.report;
    const summary = [
      `${String(scannedFiles)} file(s) scanned`,
      `${String(result.open.length)} open finding(s)`,
      `${String(allowlistedFindings.length)} allowlisted`,
      `${String(skippedFiles.length)} skipped`,
      `report ${toPosix(relative(REPO_ROOT, REPORT_PATH))}`,
    ].join(", ");
    if (result.exitCode === 0) console.log(`ok scan-secrets: ${summary}`);
    else console.error(`scan-secrets: ${summary}`);
    return result.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = error instanceof AllowlistError ? "allowlist error" : "scanner error";
    console.error(`scan-secrets: ${kind}: ${message}`);
    return 2;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main();
}
