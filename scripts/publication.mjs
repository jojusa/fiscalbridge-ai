// Publication tooling (FB-RELEASE-PREP-01). Local, read-only with respect to git: it never stages,
// commits or pushes anything.
//
//   node scripts/publication.mjs check      exact file set that would be published (tracked plus
//                                           untracked files that .gitignore does not exclude), the
//                                           structural rules and the privacy scan. Exit 1 on a finding.
//   node scripts/publication.mjs evidence [runId]
//                                           writes sanitized copies of the original local reports to
//                                           docs/evidence/ and fails if a sanitized copy still holds
//                                           a private value. The originals in reports/ are not touched.
//                                           With a verify run ID it also publishes that run's summary and logs.
//
// Findings name a rule, a file and a line, never the matched value.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  checkFileSet,
  isTextPath,
  parseFileList,
  privacyRules,
  sanitizationRules,
  sanitizeText,
  scanText,
} from "./lib/publication-core.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CERT_RUN_ID = "20261203T052150Z";
const RELEASE_PREP_RUN_ID = "20261203T192232Z";
const FINAL_RUN_ID = "20261203T212551Z";

/** Original local reports published in sanitized form: [source under reports/, destination under docs/evidence/]. */
export const EVIDENCE = Object.freeze([
  ...[
    "red-session-exhaustion-web",
    "green-session-exhaustion-web",
    "red-reclaim-idle-session",
    "green-reclaim-idle-session",
    "red-secrets-line-bound",
    "green-secrets-line-bound",
    "red-image-disk-cache",
    "green-image-disk-cache",
    "red-docker-readonly-cache-log",
    "image-inventory-2",
    "docker-smoke-2",
    "post-verify-license",
    "post-verify-secrets",
    "linux-license-eval-before",
    "linux-license-eval-after",
    "bench-after-opt",
    "engine-before",
    "engine-after",
    "secrets-scan-1",
    "core-tests-after-opt",
    "verify-run-2",
  ].map((name) => [`fb-cert-01/${name}.txt`, `fb-cert-01/${name}.txt`]),
  [`verify/${CERT_RUN_ID}/bench.log`, "fb-cert-01/verify-bench.txt"],
  ...["red-audit-limits", "green-audit-limits", "green-audit-limits-int", "contract-2", "image-inventory", "docker-smoke", "publication-check-terms", "publication-check-final", "docker-build"].map((name) => [`fb-final-01/${name}.txt`, `fb-final-01/${name}.txt`]),
  ["fb-cert-01/profile-large-ambiguity.mjs", "fb-cert-01/profile-large-ambiguity.mjs"],
  ...[
    "red-audit-retention",
    "green-audit-retention",
    "red-web-churn",
    "green-web-churn",
    "red-ipv6-client-key",
    "green-ipv6-client-key",
    "deployment-config-tests",
    "red-deployment-config-mutation",
    "image-inventory",
    "docker-smoke",
    "proxy-limit-smoke",
    "default-limit-smoke",
    "publication-core-tests",
    "docker-build",
  ].map((name) => [`fb-release-prep-01/${name}.txt`, `fb-release-prep-01/${name}.txt`]),
]);

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Machine-specific values the published files must not contain. */
export function machineTerms() {
  const terms = new Set();
  for (const value of [userInfo().username, hostname()]) if (value && value.length >= 4) terms.add(value);
  return [...terms];
}

export function publishableFiles() {
  return parseFileList(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]));
}

function check() {
  const files = publishableFiles();
  // Terms kept outside the repository (private products, clients): PUBLISH_PRIVATE_TERMS="a,b,c" at run time.
  const privateTerms = (process.env.PUBLISH_PRIVATE_TERMS ?? "").split(",").filter((term) => term.trim() !== "");
  const rules = privacyRules(machineTerms(), privateTerms);
  const problems = checkFileSet(files);
  // Local documents that .gitignore keeps out: no published file may point to them.
  const unpublished = git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", "docs", ".kiro"]);
  const unpublishedNames = parseFileList(unpublished).filter((path) => /\.md$/.test(path)).map((path) => path.split("/").pop() ?? "").filter((name) => name.length >= 12);
  const findings = [];
  const published = new Set(files);
  let scanned = 0;
  for (const file of files) {
    if (!isTextPath(file) || !existsSync(join(ROOT, file))) continue;
    scanned += 1;
    const text = readFileSync(join(ROOT, file), "utf8");
    for (const finding of scanText(text, rules)) findings.push({ file, ...finding });
    // .gitignore lists the excluded documents by design.
    for (const name of file === ".gitignore" ? [] : unpublishedNames) {
      if (new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) problems.push({ kind: "reference-to-unpublished-file", rule: file, path: name });
    }
    // A document must not link to evidence that the published set does not contain (for example a file
    // that a .gitignore rule such as *.log would leave out).
    for (const match of text.matchAll(/(?:docs\/)?evidence\/[A-Za-z0-9_./-]+\.(?:txt|md|json|mjs|log)/g)) {
      const target = match[0].startsWith("docs/") ? match[0] : `docs/${match[0]}`;
      if (!published.has(target)) problems.push({ kind: "dangling-evidence-link", rule: `${file}`, path: target });
    }
  }
  const outDir = join(ROOT, "reports", "publication");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "publish-list.txt"), `${files.join("\n")}\n`);

  const byTop = new Map();
  for (const file of files) {
    const top = file.includes("/") ? file.split("/")[0] : "(root files)";
    byTop.set(top, (byTop.get(top) ?? 0) + 1);
  }
  console.log(`publishable files: ${String(files.length)} (text files scanned: ${String(scanned)})`);
  for (const [top, count] of [...byTop.entries()].sort()) console.log(`  ${top}: ${String(count)}`);
  console.log(`structural problems: ${String(problems.length)}`);
  for (const problem of problems) console.log(`  ${problem.kind} [${problem.rule}] ${problem.path}`);
  console.log(`private terms checked: ${String(privateTerms.length)} (values are not printed)`);
  console.log(`privacy findings: ${String(findings.length)}`);
  for (const finding of findings.slice(0, 100)) console.log(`  ${finding.rule}: ${finding.file}:${String(finding.line)}`);
  console.log(`list written to reports/publication/publish-list.txt (local, not published)`);
  const ok = problems.length === 0 && findings.length === 0;
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  return ok;
}

function verifySummary(runId, label) {
  const path = join(ROOT, "reports", "verify", runId, "summary.json");
  if (!existsSync(path)) return undefined;
  const summary = JSON.parse(readFileSync(path, "utf8"));
  const seconds = (ms) => (ms / 1000).toFixed(1);
  const rows = summary.steps.map((step) => `| ${step.id} | ${step.title} | ${step.status} | ${seconds(step.durationMs)} |`);
  return [
    `# ${label} verification gate, run ${summary.runId}`,
    "",
    "Sanitized copy of the summary written by `npm run verify` (`scripts/verify.mjs`). Paths, user and host names are not included.",
    "",
    `- Status: **${summary.status}**`,
    `- Started: ${summary.startedAt}`,
    `- Finished: ${summary.finishedAt}`,
    `- Node.js: ${summary.environment.node} on ${summary.environment.platform}`,
    `- package-lock.json SHA-256: ${summary.environment.lockfileSha256}`,
    `- Gates: ${String(summary.steps.length)}, passed: ${String(summary.steps.filter((step) => step.status === "PASS").length)}`,
    "",
    "| Gate | Title | Status | Seconds |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

/**
 * Public form of the Kiro task metadata (`tasks.meta.json`, kept locally and excluded from the commit): the
 * property-test results as recorded, and for each task only the number of recorded executions and the
 * first and last timestamp. Execution and chat-session identifiers are not copied.
 */
export function kiroTasksEvidence() {
  const path = join(ROOT, ".kiro", "specs", "fiscalbridge-ai", "tasks.meta.json");
  if (!existsSync(path)) return undefined;
  const meta = JSON.parse(readFileSync(path, "utf8"));
  const iso = (ms) => new Date(ms).toISOString();
  const executionHistory = {};
  for (const [task, events] of Object.entries(meta.executionHistory ?? {})) {
    const stamps = events.map((event) => event.timestamp).filter((stamp) => Number.isFinite(stamp));
    if (stamps.length === 0) continue;
    executionHistory[task] = { events: events.length, firstUtc: iso(Math.min(...stamps)), lastUtc: iso(Math.max(...stamps)) };
  }
  const pbtResults = {};
  for (const [task, result] of Object.entries(meta.pbtResults ?? {})) {
    pbtResults[task] = { status: result.status, lastRunUtc: iso(result.lastRunTimestamp) };
  }
  const tasks = Object.values(executionHistory);
  return `${JSON.stringify(
    {
      note: "Sanitized copy of .kiro/specs/fiscalbridge-ai/tasks.meta.json. Execution and chat-session identifiers are not included.",
      taskKeys: tasks.length,
      events: tasks.reduce((sum, task) => sum + task.events, 0),
      pbtResults,
      executionHistory,
    },
    null,
    2,
  )}\n`;
}
function evidence(argv) {
  const rules = sanitizationRules({ workspace: ROOT, home: homedir(), user: userInfo().username, host: hostname() });
  const scanRules = privacyRules(machineTerms());
  const written = [];
  const missing = [];
  const leaks = [];
  const emit = (destination, text) => {
    const clean = sanitizeText(text, rules);
    for (const finding of scanText(clean, scanRules)) leaks.push(`${destination}:${String(finding.line)} ${finding.rule}`);
    const target = join(ROOT, "docs", "evidence", destination);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, clean.endsWith("\n") ? clean : `${clean}\n`);
    written.push(destination);
  };
  const kiro = kiroTasksEvidence();
  if (kiro === undefined) missing.push(".kiro/specs/fiscalbridge-ai/tasks.meta.json");
  else emit("kiro/tasks-meta-sanitized.json", kiro);
  const summary = verifySummary(CERT_RUN_ID, "FB-CERT-01");
  if (summary === undefined) missing.push(`reports/verify/${CERT_RUN_ID}/summary.json`);
  else emit("fb-cert-01/verify-summary.md", summary);
  // Verification runs that closed a task: the summary and the log of every gate. The run that closes
  // FB-FINAL-01 is given on the command line; the earlier one is fixed.
  const emitRun = (runId, label, folder) => {
    const runSummary = verifySummary(runId, label);
    if (runSummary === undefined) {
      missing.push(`reports/verify/${runId}/summary.json`);
      return;
    }
    emit(`${folder}/verify-summary.md`, runSummary);
    for (const name of readdirSync(join(ROOT, "reports", "verify", runId)).filter((file) => file.endsWith(".log")).sort()) {
      // .txt, not .log: .gitignore excludes *.log, and the evidence must be part of the published set.
      emit(`${folder}/verify-${name.replace(/\.log$/, ".txt")}`, readFileSync(join(ROOT, "reports", "verify", runId, name), "utf8"));
    }
  };
  emitRun(RELEASE_PREP_RUN_ID, "FB-RELEASE-PREP-01", "fb-release-prep-01");
  emitRun(FINAL_RUN_ID, "FB-FINAL-01", "fb-final-01");
  // The run that closes FB-RELEASE-01 is given on the command line.
  if (argv[3] !== undefined) emitRun(argv[3], "FB-RELEASE-01", "fb-release-01");
  for (const [source, destination] of EVIDENCE) {
    const path = join(ROOT, "reports", source);
    if (!existsSync(path)) missing.push(`reports/${source}`);
    else emit(destination, readFileSync(path, "utf8"));
  }
  console.log(`sanitized evidence files written: ${String(written.length)}`);
  console.log(`source reports missing: ${String(missing.length)}`);
  for (const path of missing) console.log(`  missing ${path}`);
  console.log(`private values left after sanitizing: ${String(leaks.length)}`);
  for (const leak of leaks) console.log(`  ${leak}`);
  const ok = leaks.length === 0 && missing.length === 0;
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  return ok;
}

function main(argv) {
  const command = argv[2];
  if (command === "check") return check();
  if (command === "evidence") return evidence(argv);
  console.error("usage: node scripts/publication.mjs check|evidence");
  return false;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv) ? 0 : 1;
}
