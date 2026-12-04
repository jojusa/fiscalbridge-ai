// @ts-check
/**
 * Dependency rules for FiscalBridge AI (Requirements 1.2, 1.3, 1.4).
 *
 * Run through `npm run dep:check`. Every rule has severity "error", so any
 * violation makes `depcruise` exit non-zero and print the rule name.
 *
 * Workspace packages are matched both by source path (`packages/<name>/`) and by
 * package name (`@fiscalbridge/<name>`), so a violation is caught whether the
 * import is relative, resolved through node_modules, or not resolvable yet.
 * String-literal checks (LLM endpoint URLs) and purity/money APIs live in
 * `scripts/scan-forbidden-apis.mjs`.
 */

/**
 * Matches a workspace module by repository path or by package name
 * (resolved through node_modules or left unresolved).
 */
const workspace = (dir, packageName) =>
  `^(${dir}/|${packageName}(/|$))|(^|/)node_modules/${packageName}(/|$)`;
/** Matches any module that belongs to workspace package `name` (packages/*). */
const pkg = (name) => workspace(`packages/${name}`, `@fiscalbridge/${name}`);
/** Matches any module of the examples workspace. */
const EXAMPLES = workspace("examples", "@fiscalbridge/examples");
/** Matches any module of the web application (path or package name). */
const WEB_APP = workspace("apps/web", "@fiscalbridge/web");
/** Matches an npm package by name, resolved into node_modules or left unresolved. */
const npm = (names) => `(^|(^|/)node_modules/)(${names.join("|")})(/|$)`;

const DOMAIN_PACKAGES = [
  "financial-contracts",
  "reconciliation-core",
  "reconciliation-importers",
  "anomaly-analysis",
  "reconciliation-application",
  "reconciliation-persistence",
];

/** Allowed workspace imports (exhaustive, Requirement 1.2 and structure steering). */
const ALLOWED_EDGES = {
  "financial-contracts": [],
  "reconciliation-core": ["financial-contracts"],
  "reconciliation-importers": ["financial-contracts"],
  "anomaly-analysis": ["financial-contracts"],
  "reconciliation-application": [
    "financial-contracts",
    "reconciliation-core",
    "reconciliation-importers",
    "anomaly-analysis",
  ],
  "reconciliation-persistence": ["financial-contracts", "reconciliation-application"],
};

/** One forbidden rule per domain package: any workspace target outside its allowed list. */
const edgeRules = DOMAIN_PACKAGES.map((from) => {
  const forbiddenTargets = DOMAIN_PACKAGES.filter(
    (to) => to !== from && !ALLOWED_EDGES[from].includes(to),
  ).map(pkg);
  // apps/web targets are reported once, by "no-import-of-web-app".
  forbiddenTargets.push(EXAMPLES);
  const allowed = ALLOWED_EDGES[from];
  return {
    name: `edge-${from}`,
    severity: "error",
    comment:
      `${from} may import only: ${allowed.length > 0 ? allowed.join(", ") : "(no workspace package)"}. ` +
      "Any other workspace import breaks the package graph (Requirement 1.2).",
    from: { path: `^packages/${from}/` },
    to: { path: forbiddenTargets },
  };
});

const FRAMEWORK_PACKAGES = ["next", "react", "react-dom"];

const DB_DRIVERS_AND_ORMS = [
  "pg",
  "pg-native",
  "pg-promise",
  "postgres",
  "@neondatabase/serverless",
  "@vercel/postgres",
  "mysql",
  "mysql2",
  "mariadb",
  "sqlite3",
  "better-sqlite3",
  "tedious",
  "mssql",
  "oracledb",
  "mongodb",
  "mongoose",
  "knex",
  "kysely",
  "drizzle-orm",
  "prisma",
  "@prisma/client",
  "typeorm",
  "sequelize",
  "objection",
  "@mikro-orm/[^/]+",
];

const LLM_SDKS = [
  "openai",
  "@openai/[^/]+",
  "@azure/openai",
  "@anthropic-ai/[^/]+",
  "@google/generative-ai",
  "@google/genai",
  "@google-cloud/vertexai",
  "@aws-sdk/client-bedrock[^/]*",
  "@mistralai/[^/]+",
  "cohere-ai",
  "groq-sdk",
  "together-ai",
  "replicate",
  "ollama",
  "@huggingface/inference",
  "ai",
  "@ai-sdk/[^/]+",
  "langchain",
  "@langchain/[^/]+",
  "llamaindex",
];

/** The only module allowed to talk to an LLM (Requirement 1.3, design §7). */
const OPENAI_COMPATIBLE_ADAPTER = "^apps/web/src/server/ai/openai-adapter\\.ts$";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...edgeRules,
    {
      name: "web-app-only-for-next-react",
      severity: "error",
      comment: "Only apps/web may depend on next, react or react-dom (Requirement 1.3).",
      from: { pathNot: "^apps/web/" },
      to: { path: npm(FRAMEWORK_PACKAGES) },
    },
    {
      name: "no-import-of-web-app",
      severity: "error",
      comment:
        "No package, example, script or test outside apps/web may import an apps/web module (Requirements 1.3, 2.3).",
      from: { pathNot: "^apps/web/" },
      to: { path: WEB_APP },
    },
    {
      name: "db-driver-only-in-persistence",
      severity: "error",
      comment:
        "Only reconciliation-persistence may depend on a database driver or ORM (Requirement 1.3).",
      from: { pathNot: "^packages/reconciliation-persistence/" },
      to: { path: [npm(DB_DRIVERS_AND_ORMS), "^(node:)?sqlite$"] },
    },
    {
      name: "llm-sdk-only-in-openai-adapter",
      severity: "error",
      comment:
        "Only the OpenAI_Compatible_Adapter (apps/web/src/server/ai/openai-adapter.ts) may depend on an LLM vendor SDK (Requirement 1.3).",
      from: { pathNot: OPENAI_COMPATIBLE_ADAPTER },
      to: { path: npm(LLM_SDKS) },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular imports are forbidden between packages and between modules of one package (Requirement 1.4).",
      // Third-party sources are not ours to restructure. A workspace-level node_modules
      // (for example apps/web/node_modules/ajv, which ships its TypeScript sources)
      // matches the dep:check globs, so its internal cycles are excluded here.
      from: { pathNot: "(^|/)node_modules/" },
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "(^|/)node_modules/" },
    exclude: {
      path: "(^|/)(dist|\\.next|coverage|out|test-results|playwright-report|blob-report)/",
    },
    // Type-only imports count too: a forbidden edge is forbidden even if it is erased at compile time.
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.depcruise.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx", ".json"],
      mainFields: ["module", "main", "types", "typings"],
    },
    skipAnalysisNotInRules: true,
  },
};
