#!/usr/bin/env node
// `npm run openapi:gen`: generates docs/openapi/openapi.json (Requirement 17.1).
//
//   npm run openapi:gen               write the document
//   npm run openapi:gen -- --check    exit 1 when the committed document is stale
//
// The route schemas and the document builder live in apps/web
// (src/server/api/openapi/). Root scripts may not import apps/web modules (the
// dependency rule "no-import-of-web-app"), so this launcher runs the web app's
// own generator, apps/web/scripts/openapi-gen.mjs, as a child Node.js process
// and forwards its arguments and exit code. Node.js 24 runs the TypeScript
// modules with its built-in type stripping; the ExperimentalWarning it prints
// is silenced.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generator = path.join(repositoryRoot, "apps", "web", "scripts", "openapi-gen.mjs");

const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", generator, ...process.argv.slice(2)], {
  cwd: repositoryRoot,
  stdio: "inherit",
});
if (result.error !== undefined) {
  console.error(`openapi-gen: could not start Node.js: ${result.error.message}`);
  process.exitCode = 1;
} else {
  // A child killed by a signal has no exit code: report failure.
  process.exitCode = result.status ?? 1;
}
