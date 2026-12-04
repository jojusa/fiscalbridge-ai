#!/usr/bin/env node
// Completes the Next.js standalone output so `server.js` can serve the app.
//
// `output: "standalone"` writes a self-contained server to
// `.next/standalone/apps/web/server.js` (the monorepo path under
// `outputFileTracingRoot`), but by design it does not copy the client assets
// `.next/static` or the `public/` folder (Next.js docs, "output: standalone").
// Without them the browser gets no JavaScript or CSS, and the sample-file
// download links answer 404. This script copies both next to `server.js`.
// The E2E suite (`scripts/start-standalone.mjs`) and the Docker image both use
// the result. It runs after every `npm run build` and is idempotent: it
// replaces the copies each time. Fixed paths only; nothing comes from input.
//
// It also copies license files into `public/third-party-licenses/` for code and
// fonts that the build compiles into the output, where the package's own
// `node_modules` folder (and its LICENSE) is not shipped: the web fonts (SIL OFL
// 1.1 requires the copyright notice and license to accompany each copy) and the
// MIT packages bundled into the server chunks (Zod, @noble/hashes). See
// THIRD_PARTY_NOTICES.md.
//
// Usage: node scripts/prepare-standalone.mjs

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(appDir, "..", "..");

/** Bundled packages: directory under node_modules and the served license file name. */
export const BUNDLED_LICENSES = Object.freeze([
  ["@fontsource-variable/inter", "inter-OFL-1.1.txt"],
  ["@fontsource-variable/space-grotesk", "space-grotesk-OFL-1.1.txt"],
  ["@fontsource/ibm-plex-mono", "ibm-plex-mono-OFL-1.1.txt"],
  ["zod", "zod-MIT.txt"],
  ["@noble/hashes", "noble-hashes-MIT.txt"],
]);

/** Directory of the standalone `server.js` of this app. */
export const standaloneAppDir = path.join(appDir, ".next", "standalone", "apps", "web");
export const standaloneServer = path.join(standaloneAppDir, "server.js");

/**
 * Copies `.next/static` and `public/` into the standalone app directory.
 * Returns an error message when the build output is missing, else undefined.
 */
export function prepareStandalone() {
  if (!existsSync(standaloneServer)) {
    return `No standalone build at ${path.relative(appDir, standaloneServer)}. Run \`npm run build\` first.`;
  }
  const copies = [
    [path.join(appDir, ".next", "static"), path.join(standaloneAppDir, ".next", "static")],
    [path.join(appDir, "public"), path.join(standaloneAppDir, "public")],
  ];
  for (const [from, to] of copies) {
    if (!existsSync(from)) return `Missing ${path.relative(appDir, from)}. Run \`npm run build\` first.`;
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
  }
  const licenseDir = path.join(standaloneAppDir, "public", "third-party-licenses");
  mkdirSync(licenseDir, { recursive: true });
  for (const [pkg, name] of BUNDLED_LICENSES) {
    const candidates = [path.join(appDir, "node_modules", pkg, "LICENSE"), path.join(repoRoot, "node_modules", pkg, "LICENSE")];
    const from = candidates.find((candidate) => existsSync(candidate));
    if (from === undefined) return `Missing the license file of ${pkg}. Run \`npm ci\` first.`;
    cpSync(from, path.join(licenseDir, name));
  }
  return undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problem = prepareStandalone();
  if (problem === undefined) {
    console.log("Standalone output ready: copied .next/static, public/ and the bundled-package licenses next to server.js.");
  } else {
    console.error(problem);
    process.exitCode = 1;
  }
}
