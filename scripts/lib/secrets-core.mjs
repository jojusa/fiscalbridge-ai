// Secrets scanner core (Requirements 18.1 and 19.1; task 14.2).
//
// A finding names the rule, the location, the value length and a fingerprint
// (SHA-256 over path, rule and value). It never contains the value. A reviewer
// can suppress one reviewed finding through scripts/secrets-allowlist.json by
// its fingerprint, without the scanner printing the value.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { readJsonFile, sha256Hex, toPosix, writeTextFile } from "./common.mjs";

/** Files above this size are reported as skipped. They are never ignored silently. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8000;
/**
 * Directories that are never scanned: dependency trees and build output derived from the
 * scanned sources. They are gitignored and would only add generated-code noise. The report
 * lists them so the exclusion stays visible.
 */
export const EXCLUDED_DIRECTORIES = Object.freeze([".git", "node_modules", ".next", "dist", "coverage", "playwright-report", "blob-report"]);
const SKIPPED_DIRECTORIES = new Set(EXCLUDED_DIRECTORIES);

// Markers that make a value an obvious placeholder.
const STRONG_PLACEHOLDER = /EXAMPLE|PLACEHOLDER|REDACTED|REPLACE|YOUR[_-]|<[^<>\s]*>|\$\{|x{4,}|\*{3,}/i;
const GENERIC_PLACEHOLDER = /TEST|FAKE|DUMMY|SAMPLE|SYNTHETIC|CHANGE_?ME|DEMO-/i;
const URL_PLACEHOLDER_PASSWORDS = new Set(["pass", "password", "passwd", "pwd", "changeme", "secret", "example", "test", "xxx", "xxxx", "*", "***"]);
const TRIVIAL_VALUES = new Set(["null", "undefined", "none", "empty", "secret", "password", "token", "example", "changeme"]);
const ENV_NAME_VALUE = /^[A-Z][A-Z0-9_]*$/;

/**
 * Detection rules. `kind` selects the placeholder policy: "strong" for provider formats,
 * "url" for passwords inside URLs, "generic" for named assignments. `group` is the capture
 * group that holds the secret value.
 */
export const RULES = Object.freeze([
  rule("aws-access-key-id", "strong", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, 0),
  rule("openai-style-key", "strong", /\bsk-[A-Za-z0-9_-]{20,}/g, 0),
  rule("github-token", "strong", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g, 0),
  rule("slack-token", "strong", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, 0),
  rule("google-api-key", "strong", /\bAIza[0-9A-Za-z_-]{35}\b/g, 0),
  rule("private-key-block", "strong", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g, 0),
  rule("jwt", "strong", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 0),
  rule("bearer-token", "strong", /\bBearer\s+([A-Za-z0-9._~+/=-]{20,})/g, 1),
  rule("credential-url", "url", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"`<>]+:([^\s@/'"`<>]+)@[^\s'"`<>]+/gi, 1),
  rule("dotenv-secret", "generic", /^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD)[A-Z0-9_]*[ \t]*=[ \t]*([^\s#'"]{8,})/gm, 1),
  rule("quoted-secret-assignment", "generic", /[A-Za-z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD)["']?[ \t]*[:=][ \t]*(["'`])([^"'`\s]{8,})\1/gi, 2),
]);

export const RULE_IDS = Object.freeze(RULES.map((entry) => entry.id));

function rule(id, kind, pattern, group) {
  return Object.freeze({ id, kind, pattern, group });
}

/** True when the value is an obvious placeholder, fixture marker or environment variable name. */
export function isPlaceholder(value, kind) {
  if (value === "" || STRONG_PLACEHOLDER.test(value)) return true;
  if (kind === "strong") return false;
  if (kind === "url") return URL_PLACEHOLDER_PASSWORDS.has(value.toLowerCase());
  return GENERIC_PLACEHOLDER.test(value) || ENV_NAME_VALUE.test(value) || TRIVIAL_VALUES.has(value.toLowerCase());
}

/** Fingerprint of one finding: SHA-256 over repository path, rule id and value. */
export function fingerprintOf(path, ruleId, value) {
  return sha256Hex(`${path}\u0000${ruleId}\u0000${value}`);
}

/** One line for the console. The value is never printed, only its length. */
export function formatFinding(finding) {
  return `${finding.rule} ${finding.path}:${String(finding.line)}:${String(finding.column)} fingerprint=${finding.fingerprint.slice(0, 12)} value=<redacted length=${String(finding.valueLength)}>`;
}

/** Scans one text. Returns findings sorted by position. The matched value is not stored. */
export function scanText(text, path) {
  const starts = lineStarts(text);
  const findings = [];
  for (const entry of RULES) {
    const pattern = new RegExp(entry.pattern.source, entry.pattern.flags);
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      const value = match[entry.group] ?? "";
      if (!isPlaceholder(value, entry.kind)) {
        const position = locate(starts, match.index);
        findings.push({
          rule: entry.id,
          path,
          line: position.line,
          column: position.column,
          valueLength: value.length,
          fingerprint: fingerprintOf(path, entry.id, value),
        });
      }
    }
  }
  return findings.sort(compareFindings);
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function locate(starts, index) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= index) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: index - (starts[low] ?? 0) + 1 };
}

function compareFindings(a, b) {
  return a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0);
}

/**
 * Lists the files under `root` that will be scanned. Skips node_modules and .git. Symbolic
 * links and files above MAX_FILE_BYTES are reported as skipped, never silently ignored.
 */
export function listFiles(root) {
  const files = [];
  const skipped = [];
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (directory === undefined) break;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const full = join(directory, entry.name);
      const path = toPosix(relative(root, full));
      const info = lstatSync(full);
      if (info.isSymbolicLink()) skipped.push({ path, reason: "symbolic link" });
      else if (info.isDirectory()) pending.push(full);
      else if (info.isFile() && info.size > MAX_FILE_BYTES) skipped.push({ path, reason: "larger than 10 MiB" });
      else if (info.isFile()) files.push({ full, path });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped };
}

/** Scans every text file under `root`, including .kiro, docs, fixtures and reports. */
export function scanRepository(root) {
  const { files, skipped } = listFiles(root);
  const findings = [];
  let scannedFiles = 0;
  for (const file of files) {
    const bytes = readFileSync(file.full);
    if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      skipped.push({ path: file.path, reason: "binary" });
      continue;
    }
    scannedFiles += 1;
    findings.push(...scanText(bytes.toString("utf8"), file.path));
  }
  return { scannedFiles, findings, skipped };
}

/** Raised when the allowlist document is malformed. The scanner then fails with exit code 2. */
export class AllowlistError extends Error {
  constructor(message) {
    super(message);
    this.name = "AllowlistError";
  }
}

const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates scripts/secrets-allowlist.json. Every entry needs a reviewer, a date, a reason and its
 * exact location: one literal repository path (no wildcards) and the 1-based lines it covers.
 * An entry suppresses a finding only when fingerprint (path, rule, value), rule, path and line all
 * match, so the same value elsewhere, or after the code moves, is reported again (FB-CERT-01).
 */
export function parseAllowlist(document) {
  if (!isRecord(document) || document.version !== 1 || !Array.isArray(document.entries)) {
    throw new AllowlistError("allowlist must be an object with version 1 and an entries array");
  }
  return document.entries.map((entry, index) => parseEntry(entry, index));
}

function parseEntry(entry, index) {
  const where = `allowlist entry ${String(index)}`;
  if (!isRecord(entry)) throw new AllowlistError(`${where}: must be an object`);
  const { fingerprint, rule: ruleId, path, reason, reviewer, date, lines } = entry;
  if (typeof fingerprint !== "string" || !FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new AllowlistError(`${where}: fingerprint must be 64 lowercase hexadecimal characters`);
  }
  if (typeof ruleId !== "string" || !RULE_IDS.includes(ruleId)) {
    throw new AllowlistError(`${where}: unknown rule`);
  }
  if (typeof path !== "string" || path === "") throw new AllowlistError(`${where}: path is required`);
  if (/[*?[\]{}]/.test(path)) throw new AllowlistError(`${where}: path must be one literal file path, not a pattern`);
  if (!Array.isArray(lines) || lines.length === 0 || !lines.every((line) => Number.isSafeInteger(line) && line >= 1)) {
    throw new AllowlistError(`${where}: lines must list the 1-based lines the exception covers`);
  }
  if (typeof reason !== "string" || reason.trim().length < 10) {
    throw new AllowlistError(`${where}: reason must explain the decision (at least 10 characters)`);
  }
  if (typeof reviewer !== "string" || reviewer.trim() === "") {
    throw new AllowlistError(`${where}: reviewer is required`);
  }
  if (typeof date !== "string" || !DATE_PATTERN.test(date)) {
    throw new AllowlistError(`${where}: date must be YYYY-MM-DD`);
  }
  return Object.freeze({ fingerprint, rule: ruleId, path, reason, reviewer, date, lines: Object.freeze([...lines]) });
}

/** Splits findings into open ones and allowlisted ones, and reports entries that match nothing. */
export function applyAllowlist(findings, entries) {
  const byFingerprint = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const used = new Set();
  const open = [];
  const allowed = [];
  for (const finding of findings) {
    const entry = byFingerprint.get(finding.fingerprint);
    const covers = entry !== undefined && entry.rule === finding.rule && entry.path === finding.path && entry.lines.includes(finding.line);
    if (!covers) {
      open.push(finding);
    } else {
      used.add(entry.fingerprint);
      allowed.push({ ...finding, reviewer: entry.reviewer, date: entry.date });
    }
  }
  const stale = entries.filter((entry) => !used.has(entry.fingerprint));
  return { open, allowed, stale };
}

/**
 * Runs the scan end to end. Writes a JSON report with no values when `reportPath` is given.
 * Exit code 1 when open findings remain, 0 otherwise. Throws AllowlistError on a bad allowlist.
 */
export function runSecretsScan({ root, allowlistPath, reportPath = null, generatedAt = new Date().toISOString() }) {
  const entries = existsSync(allowlistPath) ? parseAllowlist(readJsonFile(allowlistPath)) : [];
  const scan = scanRepository(root);
  const outcome = applyAllowlist(scan.findings, entries);
  const report = {
    tool: "scripts/secrets-scan.mjs",
    schema: 1,
    generatedAt,
    rules: [...RULE_IDS],
    excludedDirectories: [...EXCLUDED_DIRECTORIES],
    scannedFiles: scan.scannedFiles,
    skippedFiles: scan.skipped,
    findings: outcome.open.map(publicFinding),
    allowlistedFindings: outcome.allowed.map((finding) => ({ ...publicFinding(finding), reviewer: finding.reviewer, date: finding.date })),
    staleAllowlistEntries: outcome.stale.map((entry) => ({ fingerprint: entry.fingerprint, rule: entry.rule, path: entry.path })),
  };
  if (reportPath !== null) writeTextFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return { exitCode: outcome.open.length > 0 ? 1 : 0, report, open: outcome.open };
}

function publicFinding(finding) {
  return {
    rule: finding.rule,
    path: finding.path,
    line: finding.line,
    column: finding.column,
    valueLength: finding.valueLength,
    fingerprint: finding.fingerprint,
  };
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
