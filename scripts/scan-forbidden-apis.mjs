#!/usr/bin/env node
// Forbidden-API source scan (Requirements 1.3, 2.1, 4.10). Run by `npm run dep:check`.
//
// Uses the TypeScript AST (ts-morph), so matches inside comments and ordinary
// strings do not count, and member access through `globalThis`, element
// access (`Date["now"]`) and destructuring (`const { now } = Date`) do.
//
// Checks:
//   purity/*  in financial-contracts and reconciliation-core sources:
//             fetch, any node: or bare Node.js built-in module, process.env,
//             Date.now, zero-argument new Date(), Math.random
//   money/*   in contracts, core, importers, application sources and the
//             apps/web amount formatting module: parseFloat, Number.parseFloat, toFixed
//   llm/*     in all code outside the OpenAI_Compatible_Adapter: string literals
//             holding an LLM vendor endpoint URL, or an http(s) URL with an
//             LLM API path on a non-local host
//
// Production sources only: `src/**`, minus `*.test.ts` files. Those test files are
// excluded from each package build (`tsconfig.json` "exclude"), so they never ship;
// the built output is checked separately by the portability test (Requirement 2.2).
// The llm/* check covers every code file, tests included.
//
// Known limits (static analysis): aliasing (`const D = Date; new D()`) and
// computed names (`Math["ran" + "dom"]`) are not detected.
//
// Usage: node scripts/scan-forbidden-apis.mjs [--root <dir>]
// Exit codes: 0 no violations, 1 violations found, 2 scanner error.

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, relative, resolve, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Node, Project, SyntaxKind } from "ts-morph";

const PURE_DIRS = ["packages/financial-contracts/src", "packages/reconciliation-core/src"];
const MONEY_DIRS = [
  ...PURE_DIRS,
  "packages/reconciliation-importers/src",
  "packages/reconciliation-application/src",
];
const MONEY_FILES = ["apps/web/src/format/amount.ts"];
const LLM_SCAN_DIRS = ["packages", "apps", "examples", "scripts", "tests", "test-support"];
const OPENAI_COMPATIBLE_ADAPTER = "apps/web/src/server/ai/openai-adapter.ts";

const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.test\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  "coverage",
  "out",
  "test-results",
  "playwright-report",
  "blob-report",
  ".git",
]);

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);

// Hosts of LLM vendor APIs. Regex literals (not string literals) so this file passes its own scan.
const LLM_VENDOR_HOST =
  /(^|[^a-z0-9.-])(api\.openai\.com|[a-z0-9-]+\.openai\.azure\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|[a-z0-9-]*aiplatform\.googleapis\.com|api\.mistral\.ai|api\.cohere\.(ai|com)|api\.groq\.com|api\.together\.(xyz|ai)|api\.deepseek\.com|api\.x\.ai|openrouter\.ai|api\.perplexity\.ai|api\.fireworks\.ai|bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com|api-inference\.huggingface\.co|router\.huggingface\.co|api\.replicate\.com)/i;
const LLM_API_URL =
  /https?:\/\/([^/\s'"`]+)[^\s'"`]*\/(chat\/completions|v1\/completions|v1\/responses|v1\/messages|v1\/embeddings)/i;
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;

// ---------------------------------------------------------------- arguments

function parseRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..");
  }
  const value = argv[index + 1];
  if (value === undefined) {
    throw new Error("--root requires a directory");
  }
  return resolve(value);
}

// ---------------------------------------------------------------- file walk

function toPosix(path) {
  return path.split(sep).join("/");
}

function listCodeFiles(root, relDir) {
  const abs = join(root, relDir);
  if (!existsSync(abs)) return [];
  const out = [];
  const stack = [abs];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(full);
      } else if (entry.isFile() && CODE_FILE.test(entry.name) && !entry.name.endsWith(".d.ts.map")) {
        out.push(toPosix(relative(root, full)));
      }
    }
  }
  return out.sort();
}

function existingFiles(root, relFiles) {
  return relFiles.filter((f) => existsSync(join(root, f)) && statSync(join(root, f)).isFile());
}

// ---------------------------------------------------------------- AST helpers

function unwrap(node) {
  let current = node;
  while (
    Node.isParenthesizedExpression(current) ||
    Node.isAsExpression(current) ||
    Node.isNonNullExpression(current) ||
    Node.isSatisfiesExpression(current) ||
    Node.isTypeAssertion(current)
  ) {
    current = current.getExpression();
  }
  return current;
}

function isGlobalObject(node) {
  const n = unwrap(node);
  return Node.isIdentifier(n) && GLOBAL_OBJECTS.has(n.getText());
}

function stringArg(node) {
  const n = unwrap(node);
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return n.getLiteralText();
  return undefined;
}

/** True when `node` refers to the global `name` (`name`, `globalThis.name`, `globalThis["name"]`). */
function isGlobalRef(node, name) {
  const n = unwrap(node);
  if (Node.isIdentifier(n)) return n.getText() === name;
  if (Node.isPropertyAccessExpression(n)) return n.getName() === name && isGlobalObject(n.getExpression());
  if (Node.isElementAccessExpression(n)) {
    const arg = n.getArgumentExpression();
    return arg !== undefined && stringArg(arg) === name && isGlobalObject(n.getExpression());
  }
  return false;
}

/** Positions where an identifier is a member/property name, not a reference to a global binding. */
function isPropertyNamePosition(id) {
  const parent = id.getParent();
  if (parent === undefined) return false;
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return true;
  if (Node.isQualifiedName(parent) && parent.getRight() === id) return true;
  if (Node.isBindingElement(parent) && parent.getPropertyNameNode() === id) return true;
  if (
    (Node.isPropertyAssignment(parent) ||
      Node.isPropertyDeclaration(parent) ||
      Node.isPropertySignature(parent) ||
      Node.isMethodDeclaration(parent) ||
      Node.isMethodSignature(parent) ||
      Node.isGetAccessorDeclaration(parent) ||
      Node.isSetAccessorDeclaration(parent) ||
      Node.isEnumMember(parent)) &&
    parent.getNameNode() === id
  ) {
    return true;
  }
  if (Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent)) {
    // In `import { fetch as f }` the original name is a module member, not a global reference.
    // A bare `import { fetch }` or an alias `import { x as fetch }` creates a local `fetch` and is reported.
    return parent.getNameNode() === id && parent.getAliasNode() !== undefined;
  }
  return false;
}

/** Module specifiers referenced by a node (import/export/require/dynamic import/import type). */
function moduleSpecifierOf(node) {
  if (Node.isImportDeclaration(node) || Node.isExportDeclaration(node)) {
    return node.getModuleSpecifierValue();
  }
  if (Node.isImportEqualsDeclaration(node)) {
    const ref = node.getModuleReference();
    if (Node.isExternalModuleReference(ref)) {
      const expr = ref.getExpression();
      return expr === undefined ? undefined : stringArg(expr);
    }
    return undefined;
  }
  if (Node.isCallExpression(node)) {
    const callee = node.getExpression();
    const isImport = callee.getKind() === SyntaxKind.ImportKeyword;
    const isRequire = Node.isIdentifier(callee) && callee.getText() === "require";
    const [first] = node.getArguments();
    if ((isImport || isRequire) && first !== undefined) return stringArg(first);
    return undefined;
  }
  if (Node.isImportTypeNode(node)) {
    const arg = node.getArgument();
    if (Node.isLiteralTypeNode(arg)) {
      const literal = arg.getLiteral();
      if (Node.isStringLiteral(literal)) return literal.getLiteralText();
    }
  }
  return undefined;
}

/**
 * Finds `object.prop` in its three syntactic forms: property access, element access
 * with a literal key, and object destructuring from the object.
 */
function memberAccessHits(sourceFile, objectName, prop, isObject) {
  const matchesObject = isObject ?? ((n) => isGlobalRef(n, objectName));
  const hits = [];
  sourceFile.forEachDescendant((node) => {
    if (Node.isPropertyAccessExpression(node)) {
      if (node.getName() === prop && matchesObject(node.getExpression())) hits.push(node);
    } else if (Node.isElementAccessExpression(node)) {
      const arg = node.getArgumentExpression();
      if (arg !== undefined && stringArg(arg) === prop && matchesObject(node.getExpression())) hits.push(node);
    } else if (Node.isVariableDeclaration(node)) {
      const nameNode = node.getNameNode();
      const init = node.getInitializer();
      if (Node.isObjectBindingPattern(nameNode) && init !== undefined && matchesObject(init)) {
        for (const element of nameNode.getElements()) {
          const key = element.getPropertyNameNode()?.getText() ?? element.getNameNode().getText();
          if (key === prop) hits.push(element);
        }
      }
    }
  });
  return hits;
}

/** References to a global function such as `fetch` or `parseFloat`. */
function globalIdentifierHits(sourceFile, name) {
  const hits = [];
  sourceFile.forEachDescendant((node) => {
    if (Node.isIdentifier(node) && node.getText() === name && !isPropertyNamePosition(node)) {
      hits.push(node);
    }
  });
  // `globalThis.fetch`, `globalThis["fetch"]`, `const { fetch } = globalThis`
  for (const hit of memberAccessHits(sourceFile, "globalThis", name, isGlobalObject)) hits.push(hit);
  return dedupe(hits);
}

function dedupe(nodes) {
  const seen = new Set();
  return nodes.filter((n) => {
    const key = `${n.getStart()}:${n.getEnd()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------- checks

function checkPurity(sourceFile, report) {
  for (const hit of globalIdentifierHits(sourceFile, "fetch")) {
    report("purity/no-fetch", hit, "fetch is forbidden in pure packages (network I/O)");
  }

  sourceFile.forEachDescendant((node) => {
    const spec = moduleSpecifierOf(node);
    if (spec !== undefined && (spec.startsWith("node:") || isBuiltin(spec))) {
      report("purity/no-node-builtin", node, `Node.js built-in module "${spec}" is forbidden in pure packages`);
    }
  });
  for (const directive of sourceFile.getTypeReferenceDirectives()) {
    if (directive.getFileName() === "node") {
      report(
        "purity/no-node-builtin",
        { file: sourceFile, pos: directive.getPos() },
        'triple-slash reference to "node" types is forbidden in pure packages',
      );
    }
  }

  for (const hit of memberAccessHits(sourceFile, "process", "env")) {
    report("purity/no-process-env", hit, "process.env is forbidden in pure packages");
  }
  for (const hit of memberAccessHits(sourceFile, "Date", "now")) {
    report("purity/no-date-now", hit, "Date.now is forbidden in pure packages; use ClockPort in the application layer");
  }
  sourceFile.forEachDescendant((node) => {
    if (Node.isNewExpression(node) && isGlobalRef(node.getExpression(), "Date") && node.getArguments().length === 0) {
      report("purity/no-new-date-without-args", node, "zero-argument new Date() reads the clock and is forbidden in pure packages");
    }
  });
  for (const hit of memberAccessHits(sourceFile, "Math", "random")) {
    report("purity/no-math-random", hit, "Math.random is forbidden in pure packages; use IdGeneratorPort in the application layer");
  }
}

function checkMoney(sourceFile, report) {
  for (const hit of globalIdentifierHits(sourceFile, "parseFloat")) {
    report("money/no-parse-float", hit, "parseFloat converts amounts to floating point; use bigint minor units");
  }
  for (const hit of memberAccessHits(sourceFile, "Number", "parseFloat")) {
    report("money/no-number-parse-float", hit, "Number.parseFloat converts amounts to floating point; use bigint minor units");
  }
  const anyObject = () => true;
  for (const hit of memberAccessHits(sourceFile, "*", "toFixed", anyObject)) {
    report("money/no-to-fixed", hit, "toFixed rounds floating-point numbers; format bigint minor units with formatMinorUnits");
  }
}

function checkLlmUrls(sourceFile, report) {
  sourceFile.forEachDescendant((node) => {
    let text;
    if (
      Node.isStringLiteral(node) ||
      Node.isNoSubstitutionTemplateLiteral(node) ||
      Node.isTemplateHead(node) ||
      Node.isTemplateMiddle(node) ||
      Node.isTemplateTail(node)
    ) {
      text = node.getLiteralText();
    } else {
      return;
    }
    if (LLM_VENDOR_HOST.test(text)) {
      report("llm/no-endpoint-url-outside-adapter", node, "LLM vendor endpoint URL outside the OpenAI_Compatible_Adapter");
      return;
    }
    const apiUrl = LLM_API_URL.exec(text);
    if (apiUrl !== null && !LOCAL_HOST.test(apiUrl[1] ?? "")) {
      report("llm/no-endpoint-url-outside-adapter", node, "LLM API endpoint URL on a non-local host outside the OpenAI_Compatible_Adapter");
    }
  });
}

// ---------------------------------------------------------------- main

function main() {
  const root = parseRoot(process.argv.slice(2));
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });

  const violations = [];
  const sources = new Map();
  const load = (relPath) => {
    let sf = sources.get(relPath);
    if (sf === undefined) {
      sf = project.createSourceFile(`/${relPath}`, readFileSync(join(root, relPath), "utf8"), { overwrite: true });
      sources.set(relPath, sf);
    }
    return sf;
  };
  const reporterFor = (relPath) => (rule, nodeOrPos, message) => {
    const sf = load(relPath);
    const pos = Node.isNode(nodeOrPos) ? nodeOrPos.getStart() : nodeOrPos.pos;
    const { line, column } = sf.getLineAndColumnAtPos(pos);
    violations.push({ rule, file: relPath, line, column, message });
  };

  const production = (dirs) => dirs.flatMap((d) => listCodeFiles(root, d)).filter((f) => !TEST_FILE.test(f));

  const pureFiles = production(PURE_DIRS);
  for (const f of pureFiles) checkPurity(load(f), reporterFor(f));

  const moneyFiles = [...production(MONEY_DIRS), ...existingFiles(root, MONEY_FILES)];
  for (const f of moneyFiles) checkMoney(load(f), reporterFor(f));

  const llmFiles = LLM_SCAN_DIRS.flatMap((d) => listCodeFiles(root, d)).filter((f) => f !== OPENAI_COMPATIBLE_ADAPTER);
  for (const f of llmFiles) checkLlmUrls(load(f), reporterFor(f));

  const unique = dedupeViolations(violations);
  for (const v of unique) {
    console.error(`  error [${v.rule}] ${v.file}:${String(v.line)}:${String(v.column)}  ${v.message}`);
  }
  const scanned = `purity: ${String(pureFiles.length)} files, money: ${String(moneyFiles.length)} files, llm-url: ${String(llmFiles.length)} files`;
  if (unique.length > 0) {
    console.error(`\nscan-forbidden-apis: ${String(unique.length)} violation(s) (${scanned})`);
    return 1;
  }
  console.log(`ok scan-forbidden-apis: no forbidden API usage found (${scanned})`);
  return 0;
}

function dedupeViolations(list) {
  const seen = new Set();
  return list
    .filter((v) => {
      const key = `${v.rule}|${v.file}|${String(v.line)}|${String(v.column)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`scan-forbidden-apis: scanner error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
