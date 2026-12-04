// Focused tests for the publication tooling (FB-RELEASE-PREP-01). Sample private values are built from
// parts at run time so that this file does not trip the privacy scan it tests.
import { describe, expect, it } from "vitest";
import {
  checkFileSet,
  isTextPath,
  parseFileList,
  privacyRules,
  sanitizationRules,
  sanitizeText,
  scanText,
} from "../lib/publication-core.mjs";

const BACKSLASH = String.fromCharCode(92);
const winPath = (...parts) => ["C:", ...parts].join(BACKSLASH);
const rulesOf = (text, terms = []) => scanText(text, privacyRules(terms)).map((finding) => finding.rule);

describe("privacy scan", () => {
  it("finds an absolute Windows path of a user profile or a workspace, with its line", () => {
    const text = ["fine", `at ${winPath("Users", "someone", "app")}`, `cwd ${winPath("Desarrollos", "Project")}`].join("\n");
    expect(scanText(text, privacyRules())).toEqual([
      { rule: "absolute-local-path", line: 2 },
      { rule: "absolute-local-path", line: 3 },
    ]);
    expect(rulesOf(["C:", "Users", "someone", "app"].join("/"))).toContain("absolute-local-path");
  });

  it("finds Unix home directories except the fictitious /home/demo", () => {
    expect(rulesOf(["", "home", "someone", "x"].join("/"))).toEqual(["unix-home-path"]);
    expect(rulesOf(["", "Users", "someone"].join("/"))).toEqual(["unix-home-path"]);
    expect(rulesOf(["", "home", "demo"].join("/"))).toEqual([]);
  });

  it("finds Kiro execution and chat identifiers", () => {
    expect(rulesOf(`"${"execution"}Id": "x"`)).toEqual(["kiro-identifier"]);
    expect(rulesOf(`"${"chatSession"}Id": "x"`)).toEqual(["kiro-identifier"]);
    expect(rulesOf(["sess", "c41f12f5-acb5-4eac"].join("_"))).toEqual(["kiro-identifier"]);
  });

  it("finds private network addresses and Windows host names, not loopback or documentation ranges", () => {
    expect(rulesOf(["192", "168", "1", "20"].join("."))).toEqual(["private-network-address"]);
    expect(rulesOf(["10", "0", "0", "5"].join("."))).toEqual(["private-network-address"]);
    expect(rulesOf(["DESKTOP", "AB12CD3"].join("-"))).toEqual(["windows-host-name"]);
    expect(rulesOf("127.0.0.1 203.0.113.7 198.51.100.1")).toEqual([]);
  });

  it("finds e-mail addresses unless the domain is reserved for documentation or tests", () => {
    expect(rulesOf(["someone", "company.com"].join("@"))).toEqual(["email-address"]);
    expect(rulesOf(["user:pass", "llm.example.invalid"].join("@"))).toEqual([]);
    expect(rulesOf(["owner", "example.org"].join("@"))).toEqual([]);
    expect(rulesOf("@fiscalbridge/financial-contracts and @types/node")).toEqual([]);
  });

  it("finds the private terms it is given, in any case and as whole words, and reports only the rule", () => {
    const rules = privacyRules([], ["acme corp", "zzprivate"]);
    expect(scanText("by ZZPrivate today", rules)).toEqual([{ rule: "private-term", line: 1 }]);
    expect(scanText("ACME   Corp invoice", rules)).toEqual([{ rule: "private-term", line: 1 }]);
    expect(scanText("zzprivates and acmecorp", rules)).toEqual([]);
    // Terms shorter than 3 characters would match ordinary text and are ignored.
    expect(scanText("ab", privacyRules([], ["ab"]))).toEqual([]);
  });

  it("finds the machine identity terms it is given, as whole words only", () => {
    const terms = ["maquina01"];
    expect(rulesOf("run by maquina01 today", terms)).toEqual(["machine-identity"]);
    expect(rulesOf("maquina0123", terms)).toEqual([]);
    // Exact case only, so that a user name that is also an ordinary word does not flag prose.
    expect(rulesOf("Run by MAQUINA01", terms)).toEqual([]);
    // Short terms are ignored: they would match ordinary words.
    expect(rulesOf("run by bob", ["bob"])).toEqual([]);
  });
});

describe("published file set", () => {
  const required = [
    ".kiro/specs/fiscalbridge-ai/requirements.md",
    ".kiro/specs/fiscalbridge-ai/design.md",
    ".kiro/specs/fiscalbridge-ai/tasks.md",
    ".kiro/steering/product.md",
    ".kiro/hooks/core-focused-tests.json",
    "LICENSE",
    "README.md",
    "THIRD_PARTY_NOTICES.md",
    ".env.example",
    "package-lock.json",
  ];

  it("accepts the Kiro specs, steering and hooks together with the legal files", () => {
    expect(checkFileSet([...required, "packages/a/src/index.ts", "docs/evidence/README.md"])).toEqual([]);
  });

  it("reports internal reports, Kiro execution metadata, env files, build output and logs", () => {
    const bad = [
      "reports/fb-cert-01/verify-final.txt",
      ".kiro/specs/fiscalbridge-ai/tasks.meta.json",
      ".env.local",
      "apps/web/.next/server/a.js",
      "packages/a/dist/index.js",
      "packages/a/tsconfig.tsbuildinfo",
      "node_modules/x/index.js",
      "debug.log",
      "scratch.bak",
    ];
    const rules = checkFileSet([...required, ...bad]).map((problem) => problem.path);
    expect(rules.sort()).toEqual([...bad].sort());
  });

  it("rejects the internal working documents if they are ever published", () => {
    const internal = ["publication-checklist", "pending-decisions", "license-inventory", "official-requirements"].map((name) => `docs/hackathon/${name}.md`);
    expect(checkFileSet([...required, ...internal]).filter((problem) => problem.rule === "internal working document")).toHaveLength(4);
    expect(checkFileSet([...required, "docs/hackathon/devpost.md"])).toEqual([]);
  });

  it("does not mistake .env.example for an environment file", () => {
    expect(checkFileSet(required).some((problem) => problem.path === ".env.example")).toBe(false);
  });

  it("reports a missing spec, steering file, hook or legal file", () => {
    const without = required.filter((path) => path !== ".kiro/hooks/core-focused-tests.json" && path !== "LICENSE");
    const missing = checkFileSet(without).filter((problem) => problem.kind === "missing");
    expect(missing).toHaveLength(2);
  });

  it("parses NUL-separated git output into sorted POSIX paths", () => {
    expect(parseFileList("b/x.ts\0a\\y.ts\0")).toEqual(["a/y.ts", "b/x.ts"]);
  });

  it("does not read fonts and images as text", () => {
    expect(isTextPath("apps/web/public/font.woff2")).toBe(false);
    expect(isTextPath("docs/a.md")).toBe(true);
    expect(isTextPath("LICENSE")).toBe(true);
  });
});

describe("sanitizing local reports", () => {
  const workspace = winPath("Desarrollos", "FiscalBridgeAI");
  const rules = sanitizationRules({ workspace, home: winPath("Users", "someone"), user: "someone", host: "maquina01" });

  it("replaces the workspace, home, user, host and other drive paths, whatever the slash style", () => {
    const text = [
      `cwd ${workspace}${BACKSLASH}reports`,
      `cwd ${workspace.replaceAll(BACKSLASH, "/")}/reports`,
      `cache ${winPath("Users", "someone", "AppData")}`,
      `tool ${winPath("Program Files", "Docker", "docker.exe")}`,
      "run by someone on maquina01",
    ].join("\n");
    const clean = sanitizeText(text, rules);
    expect(clean).toBe(["cwd <repo>" + BACKSLASH + "reports", "cwd <repo>/reports", "cache <home>" + BACKSLASH + "AppData", "tool <path>", "run by <user> on <host>"].join("\n"));
    expect(scanText(clean, privacyRules(["someone", "maquina01"]))).toEqual([]);
  });

  it("removes terminal color codes and keeps LF line endings", () => {
    expect(sanitizeText(`${String.fromCharCode(27)}[32mok${String.fromCharCode(27)}[0m\r\nnext`, rules)).toBe("ok\nnext");
  });

  it("keeps ordinary text, URLs and the fictitious /home/demo unchanged", () => {
    const text = "http://127.0.0.1:3000/api/demo -> 201 HOME=/home/demo";
    expect(sanitizeText(text, rules)).toBe(text);
  });
});
