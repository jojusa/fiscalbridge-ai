#!/usr/bin/env node
// Writes the OpenAPI 3.1 document of the HTTP_API (Requirement 17.1).
//
// Usage (from the repository root, after the domain packages are built with `tsc -b`):
//   node apps/web/scripts/openapi-gen.mjs           write docs/openapi/openapi.json
//   node apps/web/scripts/openapi-gen.mjs --check   exit 1 when the file is missing or stale
//
// Normally started through `npm run openapi:gen` (scripts/openapi-gen.mjs). The
// document is built by src/server/api/openapi/document.ts, which Node.js 24
// loads directly with its built-in type stripping (no Next.js, no bundler). Its
// runtime imports are only `zod` and the built `dist/` of the workspace packages.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const target = path.join(repositoryRoot, "docs", "openapi", "openapi.json");
const relativeTarget = path.relative(repositoryRoot, target).split(path.sep).join("/");

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== "--check");
if (unknown.length > 0) {
  console.error(`openapi-gen: unknown argument(s): ${unknown.join(" ")}`);
  process.exit(2);
}
const checkOnly = args.includes("--check");

let documentModule;
try {
  documentModule = await import("../src/server/api/openapi/document.ts");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`openapi-gen: could not load the OpenAPI registry (${message}).`);
  console.error("openapi-gen: build the workspace packages first (`npx tsc -b`, part of `npm run build` and `npm run typecheck`).");
  process.exit(1);
}

const text = documentModule.serializeOpenApiDocument(documentModule.buildOpenApiDocument());
const operations = documentModule.API_OPERATIONS.length;

if (checkOnly) {
  const current = existsSync(target) ? readFileSync(target, "utf8").replace(/\r\n/g, "\n") : undefined;
  if (current !== text) {
    console.error(`openapi-gen: ${relativeTarget} is ${current === undefined ? "missing" : "stale"}; run \`npm run openapi:gen\`.`);
    process.exit(1);
  }
  console.log(`openapi-gen: ${relativeTarget} is up to date (${String(operations)} operations).`);
} else {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
  console.log(`openapi-gen: wrote ${relativeTarget} (${String(operations)} operations, ${String(Buffer.byteLength(text))} bytes).`);
}
