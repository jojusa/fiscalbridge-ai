// Pure parts of the publication tooling (FB-RELEASE-PREP-01): which files may be published and what
// must not appear in them. No file system or process access here; `scripts/publication.mjs` supplies it.

/** Extensions that are never read as text. */
export const BINARY_EXTENSIONS = new Set([".woff", ".woff2", ".ttf", ".otf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz"]);

/** Files that must be in the published set: the Kiro specs, steering and hooks stay visible. */
export const REQUIRED_PUBLISHED = Object.freeze([
  /^\.kiro\/specs\/[^/]+\/requirements\.md$/,
  /^\.kiro\/specs\/[^/]+\/design\.md$/,
  /^\.kiro\/specs\/[^/]+\/tasks\.md$/,
  /^\.kiro\/steering\/[^/]+\.md$/,
  /^\.kiro\/hooks\/[^/]+\.json$/,
  /^LICENSE$/,
  /^README\.md$/,
  /^THIRD_PARTY_NOTICES\.md$/,
  /^\.env\.example$/,
  /^package-lock\.json$/,
]);

/** Files that must never be in the published set (local evidence, local state, build output, secrets). */
export const FORBIDDEN_PUBLISHED = Object.freeze([
  { name: "internal reports", test: (path) => /^reports\//.test(path) },
  { name: "Kiro execution and chat identifiers", test: (path) => /^\.kiro\/specs\/[^/]+\/tasks\.meta\.json$/.test(path) },
  { name: "environment file", test: (path) => /(^|\/)\.env(\.|$)/.test(path) && !/(^|\/)\.env\.example$/.test(path) },
  { name: "dependencies", test: (path) => /(^|\/)node_modules\//.test(path) },
  { name: "build output", test: (path) => /(^|\/)(dist|\.next|out|coverage|test-results|playwright-report|blob-report)\//.test(path) },
  { name: "TypeScript build info", test: (path) => /\.tsbuildinfo$/.test(path) },
  { name: "git metadata", test: (path) => /(^|\/)\.git\//.test(path) },
  { name: "temporary or backup file", test: (path) => /(^|\/)tmp\/|\.(tmp|bak|orig|swp)$|~$/.test(path) },
  { name: "log file", test: (path) => /\.log$/.test(path) },
  { name: "internal working document", test: (path) => /^docs\/hackathon\/(publication-checklist|pending-decisions|license-inventory|official-requirements)\.md$/.test(path) },
]);

/** Domains that are reserved for documentation and tests: an e-mail-like string there is not personal data. */
const RESERVED_DOMAIN = /(^|\.)(example|invalid|test|localhost)(\.[a-z]+)?$|^(example\.(com|org|net))$/i;

/**
 * Patterns that must not appear in published text. Each one reports a file and a line, never the matched
 * value (a local path or a user name is exactly what must not be copied into a report).
 * `extraTerms` are literal strings of the current machine, such as the OS user name and the host name. They are
 * matched with their exact case: a user name that is also an ordinary word ("usuario") would otherwise flag prose.
 */
export function privacyRules(extraTerms = [], privateTerms = []) {
  const escaped = extraTerms.filter((term) => term.length >= 4).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const privateEscaped = privateTerms.filter((term) => term.trim().length >= 3).map((term) => term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  const rules = [
    {
      name: "absolute-local-path",
      pattern: /(?<![A-Za-z0-9])[A-Za-z]:[\\/]{1,2}(?:Users|Documents and Settings|Desarrollos|Projects|Source|work|dev)[\\/]/i,
    },
    { name: "unix-home-path", pattern: /(?:\/Users\/|\/home\/)(?!demo\b)[A-Za-z][A-Za-z0-9._-]*/ },
    { name: "kiro-identifier", pattern: /"(?:executionId|chatSessionId)"\s*:|\bsess_[0-9a-f]{8}-[0-9a-f]{4}-/ },
    { name: "private-network-address", pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/ },
    { name: "windows-host-name", pattern: /\b(?:DESKTOP|LAPTOP)-[A-Z0-9]{6,8}\b/ },
  ];
  // Terms the owner keeps outside the repository (private products, clients). Matched whole-word, any case.
  // The terms are supplied at run time and never written to a file or a report: findings name only the rule.
  if (privateEscaped.length > 0) {
    rules.push({ name: "private-term", pattern: new RegExp(`(?<![A-Za-z0-9])(?:${privateEscaped.join("|")})(?![A-Za-z0-9])`, "i") });
  }
  if (escaped.length > 0) {
    rules.push({ name: "machine-identity", pattern: new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join("|")})(?![A-Za-z0-9])`) });
  }
  return rules;
}

// The domain must end in letters: `package@1.2.3` (a version) is not an address.
const EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9-])/g;

/** Findings of one text file: [{ rule, line }]. */
export function scanText(text, rules) {
  const findings = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    for (const rule of rules) {
      if (rule.pattern.test(line)) findings.push({ rule: rule.name, line: index + 1 });
    }
    for (const match of line.matchAll(EMAIL)) {
      const domain = match[1] ?? "";
      // Package scopes and decorators such as `@fiscalbridge/x` have no local part, so they never match.
      if (!RESERVED_DOMAIN.test(domain)) findings.push({ rule: "email-address", line: index + 1 });
    }
  }
  return findings;
}

/** Splits `git ls-files -z` output into POSIX paths. */
export function parseFileList(output) {
  return output
    .split("\0")
    .filter((path) => path !== "")
    .map((path) => path.replaceAll("\\", "/"))
    .sort();
}

/** Structural findings of a published file set: forbidden files and missing required files. */
export function checkFileSet(paths) {
  const problems = [];
  for (const path of paths) {
    for (const rule of FORBIDDEN_PUBLISHED) {
      if (rule.test(path)) problems.push({ kind: "forbidden", rule: rule.name, path });
    }
  }
  for (const required of REQUIRED_PUBLISHED) {
    if (!paths.some((path) => required.test(path))) problems.push({ kind: "missing", rule: String(required), path: "" });
  }
  return problems;
}

/** True when the file is read as text by the scan. */
export function isTextPath(path) {
  const dot = path.lastIndexOf(".");
  return dot === -1 || !BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase());
}

/**
 * Replacement rules that turn a local report into public evidence. Order matters: the longest paths first.
 * `home` and `user` are the current machine's values, passed in so that no private value lives in source.
 */
export function sanitizationRules({ workspace, home, user, host }) {
  const asPattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\\/]+/g, "[\\\\/]+");
  const rules = [];
  if (workspace) rules.push([new RegExp(asPattern(workspace), "gi"), "<repo>"]);
  if (home) rules.push([new RegExp(asPattern(home), "gi"), "<home>"]);
  // Terminal color codes: the escape character is built at run time (a literal one trips no-control-regex).
  rules.push([new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g"), ""]);
  // A drive path may hold spaces ("Program Files"): a space continues the path only when a slash follows the word.
  rules.push([/(?<![A-Za-z0-9])[A-Za-z]:[\\/]{1,2}[^\s"'<>|:*?]+(?: [^\s"'<>|:*?\\/]+(?=[\\/])[^\s"'<>|:*?]*)*/g, "<path>"]);
  rules.push([/(?:\/Users\/|\/home\/)(?!demo\b)[A-Za-z][A-Za-z0-9._-]*/g, "<home>"]);
  rules.push([/\bsess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<session-id>"]);
  rules.push([/\b(?:DESKTOP|LAPTOP)-[A-Z0-9]{6,8}\b/g, "<host>"]);
  for (const [term, label] of [[user, "<user>"], [host, "<host>"]]) {
    if (term && term.length >= 4) rules.push([new RegExp(`(?<![A-Za-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "g"), label]);
  }
  return rules;
}

/** Applies the sanitization rules and normalizes line endings to LF. */
export function sanitizeText(text, rules) {
  let result = text.replaceAll("\r\n", "\n");
  for (const [pattern, replacement] of rules) result = result.replace(pattern, replacement);
  return result;
}
