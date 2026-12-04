// Focused tests for the secrets scanner (task 14.2). Synthetic secrets are assembled at run
// time, so this file contains no secret-shaped literal. Placeholders are written literally.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AllowlistError,
  applyAllowlist,
  fingerprintOf,
  formatFinding,
  parseAllowlist,
  runSecretsScan,
  scanRepository,
  scanText,
} from "../lib/secrets-core.mjs";

// Built from fragments so that no secret-shaped literal appears in this file.
const SYNTHETIC = Object.freeze({
  aws: "AKIA" + "7QZK3WJ2MNPLRT5B",
  openai: "sk-" + "a".repeat(32),
  github: "ghp_" + "b".repeat(36),
  password: ["Zq8rT2vB", "9mW4xN7p"].join(""),
  apiKey: ["k9Pq2vX7", "mR4tZ8wL"].join(""),
});

const rulesOf = (text) => scanText(text, "probe.txt").map((finding) => finding.rule);

describe("provider formats", () => {
  it("reports a synthetic AWS access key id", () => {
    expect(rulesOf(`key = ${SYNTHETIC.aws}`)).toEqual(["aws-access-key-id"]);
  });

  it("ignores the documented AWS example key", () => {
    expect(rulesOf("AKIAIOSFODNN7EXAMPLE")).toEqual([]);
  });

  it("reports OpenAI-style and GitHub tokens but not placeholders", () => {
    const text = `${SYNTHETIC.openai}\n${SYNTHETIC.github}\nsk-<your-key-here>\nghp_${"x".repeat(36)}`;
    const findings = scanText(text, "probe.txt");
    expect(findings.map((finding) => [finding.rule, finding.line])).toEqual([
      ["openai-style-key", 1],
      ["github-token", 2],
    ]);
  });

  it("reports a private key header", () => {
    expect(rulesOf(["-----BEGIN RSA ", "PRIVATE KEY-----"].join(""))).toEqual(["private-key-block"]);
  });
});

describe("credentials inside URLs", () => {
  it("accepts placeholder users and passwords", () => {
    expect(rulesOf("postgres://USER:PASSWORD@localhost:55432/DATABASE")).toEqual([]);
    expect(rulesOf("https://user:pass@llm.example.invalid/v1")).toEqual([]);
  });

  it("reports a non-placeholder password", () => {
    expect(rulesOf(`postgres://svc:${SYNTHETIC.password}@db.example.net/app`)).toEqual(["credential-url"]);
  });
});

describe("named assignments", () => {
  it("reports a quoted secret assigned to a key name", () => {
    expect(rulesOf(`const API_KEY = "${SYNTHETIC.apiKey}";`)).toEqual(["quoted-secret-assignment"]);
  });

  it("does not treat fetch options such as credentials or cache values as secrets", () => {
    expect(rulesOf('fetch(url, { credentials: "same-origin", cache: "no-store" });')).toEqual([]);
  });

  it("accepts placeholders, fixture markers and environment variable names", () => {
    const text = [
      'OPENAI_API_KEY: "changeme"',
      'ANTHROPIC_API_KEY = "<redacted>"',
      'TOKEN = "test-token-value"',
      'API_KEY = "FISCALBRIDGE_LLM_API_KEY"',
    ].join("\n");
    expect(rulesOf(text)).toEqual([]);
  });

  it("reports an unquoted dotenv value and ignores empty and unrelated entries", () => {
    expect(rulesOf(`FISCALBRIDGE_LLM_API_KEY=${SYNTHETIC.apiKey}`)).toEqual(["dotenv-secret"]);
    expect(rulesOf("FISCALBRIDGE_LLM_API_KEY=\nAI_MODE=deterministic")).toEqual([]);
  });
});

describe("locations and redaction", () => {
  it("reports the line and column of the value's assignment", () => {
    const [finding] = scanText(`x\ny\nAPI_KEY = "${SYNTHETIC.apiKey}"`, "a.ts");
    expect([finding?.line, finding?.column]).toEqual([3, 1]);
  });

  it("never includes the secret value in findings or console lines", () => {
    const text = `API_KEY = "${SYNTHETIC.apiKey}"\nkey = ${SYNTHETIC.aws}`;
    const findings = scanText(text, "a.ts");
    expect(findings).toHaveLength(2);
    const printed = findings.map(formatFinding).join("\n") + JSON.stringify(findings);
    expect(printed).not.toContain(SYNTHETIC.apiKey);
    expect(printed).not.toContain(SYNTHETIC.aws);
    expect(printed).toContain("<redacted length=16>");
  });

  it("binds each fingerprint to its path, rule and value", () => {
    const value = SYNTHETIC.apiKey;
    expect(fingerprintOf("a.ts", "dotenv-secret", value)).not.toBe(fingerprintOf("b.ts", "dotenv-secret", value));
    expect(fingerprintOf("a.ts", "dotenv-secret", value)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("allowlist", () => {
  const validEntry = {
    fingerprint: "a".repeat(64),
    rule: "dotenv-secret",
    path: "docs/example.md",
    reason: "Reviewed fixture for the test suite",
    reviewer: "owner",
    date: "2026-12-02",
    lines: [1],
  };

  it("accepts a well-formed entry", () => {
    expect(parseAllowlist({ version: 1, entries: [validEntry] })).toHaveLength(1);
  });

  it.each([
    ["missing reviewer", { ...validEntry, reviewer: " " }],
    ["short fingerprint", { ...validEntry, fingerprint: "abc" }],
    ["unknown rule", { ...validEntry, rule: "made-up-rule" }],
    ["short reason", { ...validEntry, reason: "ok" }],
    ["bad date", { ...validEntry, date: "02/12/2026" }],
    ["no lines (FB-CERT-01: every exception names its location)", { ...validEntry, lines: undefined }],
    ["empty lines", { ...validEntry, lines: [] }],
    ["a non-positive line", { ...validEntry, lines: [0] }],
    ["a wildcard path", { ...validEntry, path: "apps/**/*.test.ts" }],
  ])("rejects an entry with %s", (_label, entry) => {
    expect(() => parseAllowlist({ version: 1, entries: [entry] })).toThrow(AllowlistError);
  });

  it("suppresses a matching fingerprint and reports entries that match nothing", () => {
    const finding = scanText(`API_KEY = "${SYNTHETIC.apiKey}"`, "a.ts")[0];
    if (finding === undefined) throw new Error("expected one finding");
    const entries = parseAllowlist({
      version: 1,
      entries: [{ ...validEntry, fingerprint: finding.fingerprint, rule: finding.rule, path: "a.ts" }, validEntry],
    });
    const outcome = applyAllowlist([finding], entries);
    expect(outcome.open).toEqual([]);
    expect(outcome.allowed).toHaveLength(1);
    expect(outcome.stale.map((entry) => entry.fingerprint)).toEqual([validEntry.fingerprint]);
  });

  it("suppresses only the reviewed lines: the same value on another line stays open (FB-CERT-01)", () => {
    const findings = scanText(`API_KEY = "${SYNTHETIC.apiKey}"\n\nAPI_KEY = "${SYNTHETIC.apiKey}"`, "a.ts");
    expect(findings.map((finding) => finding.line)).toEqual([1, 3]);
    const [first] = findings;
    if (first === undefined) throw new Error("expected findings");
    const entries = parseAllowlist({
      version: 1,
      entries: [{ ...validEntry, fingerprint: first.fingerprint, rule: first.rule, path: "a.ts", lines: [1] }],
    });
    const outcome = applyAllowlist(findings, entries);
    expect(outcome.allowed.map((finding) => finding.line)).toEqual([1]);
    expect(outcome.open.map((finding) => finding.line)).toEqual([3]);
  });
});

describe("repository scan", () => {
  const roots = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "fb-secrets-"));
    roots.push(root);
    const write = (relative, content) => {
      const full = join(root, relative);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content);
    };
    write(".kiro/steering/rules.md", `API_KEY = "${SYNTHETIC.apiKey}"\n`);
    write("docs/notes.md", "Set FISCALBRIDGE_LLM_API_KEY in your environment.\n");
    write("reports/run.log", `key = ${SYNTHETIC.aws}\n`);
    write(".next/cache/chunk.js", `API_KEY = "${SYNTHETIC.apiKey}"\n`);
    write("src/app.ts", `const API_TOKEN = "${SYNTHETIC.password}";\n`);
    write("node_modules/pkg/index.js", `API_KEY = "${SYNTHETIC.apiKey}"\n`);
    write("bin/blob.dat", `\u0000${SYNTHETIC.aws}`);
    write(".env.example", "FISCALBRIDGE_LLM_API_KEY=<redacted-placeholder>\nAI_MODE=deterministic\n");
    return root;
  }

  it("scans .kiro, docs and reports, skips node_modules and binary files", () => {
    const scan = scanRepository(fixture());
    const paths = [...new Set(scan.findings.map((finding) => finding.path))].sort();
    expect(paths).toEqual([".kiro/steering/rules.md", "reports/run.log", "src/app.ts"]);
    expect(scan.skipped).toContainEqual({ path: "bin/blob.dat", reason: "binary" });
  });

  it("fails while findings are open, then passes once every finding is allowlisted", () => {
    const root = fixture();
    const allowlistPath = join(root, "allowlist.json");
    const first = runSecretsScan({ root, allowlistPath, reportPath: join(root, "report.json") });
    expect(first.exitCode).toBe(1);
    const reportText = readFileSync(join(root, "report.json"), "utf8");
    expect(reportText).not.toContain(SYNTHETIC.apiKey);
    expect(reportText).not.toContain(SYNTHETIC.aws);

    const entries = first.open.map((finding) => ({
      fingerprint: finding.fingerprint,
      rule: finding.rule,
      path: finding.path,
      reason: "Synthetic fixture reviewed in the scanner test",
      reviewer: "test-suite",
      date: "2026-12-02",
      lines: [finding.line],
    }));
    writeFileSync(allowlistPath, JSON.stringify({ version: 1, entries }));
    const second = runSecretsScan({ root, allowlistPath });
    expect(second.exitCode).toBe(0);
    expect(second.report.allowlistedFindings).toHaveLength(entries.length);
    expect(existsSync(join(root, "report.json"))).toBe(true);
  });

  it("returns the allowlist error for a malformed allowlist", () => {
    const root = fixture();
    const allowlistPath = join(root, "bad.json");
    writeFileSync(allowlistPath, JSON.stringify({ version: 2, entries: [] }));
    expect(() => runSecretsScan({ root, allowlistPath })).toThrow(AllowlistError);
  });
});
