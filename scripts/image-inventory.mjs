// Inventory of the Docker image (FB-RELEASE-PREP-01). It confirms that the image distributes no
// sharp, no libvips and no other LGPL image library, and lists what it does distribute.
//
//   docker run --rm --network none -v "$PWD/scripts/image-inventory.mjs:/inventory.mjs:ro" \
//     fiscalbridge-web:local node /inventory.mjs
//
// It reads the file system only, opens no connection and exits 1 when a forbidden component is found.
// Two parts:
//   1. Application packages: every package.json under /app/node_modules and /app/apps/web/node_modules
//      with its declared license.
//   2. Whole image: every file path outside /proc, /sys and /dev, checked against the names of the
//      components that must not be present (sharp, @img/*, libvips and the image codecs it bundles,
//      native add-ons of build tools, test tools).
// The Debian base layer ships system libraries under their own licenses (for example GNU C library,
// LGPL-2.1). They come from the base image, are not changed by this repository and are out of scope here.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

/** Path fragments (lowercase) that must not appear anywhere in the image. */
export const FORBIDDEN_PATH_PATTERNS = Object.freeze([
  { name: "sharp", test: (path) => /(^|\/)node_modules\/sharp(\/|$)/.test(path) },
  { name: "@img (sharp binaries, libvips)", test: (path) => /(^|\/)node_modules\/@img(\/|$)/.test(path) },
  { name: "libvips", test: (path) => /(^|\/)libvips[^/]*$/.test(path) },
  { name: "sharp native add-on", test: (path) => /(^|\/)sharp-[a-z0-9-]+\.node$/.test(path) },
  { name: "lightningcss", test: (path) => /(^|\/)node_modules\/lightningcss[^/]*(\/|$)/.test(path) },
  { name: "caniuse-lite", test: (path) => /(^|\/)node_modules\/caniuse-lite(\/|$)/.test(path) },
  { name: "axe-core", test: (path) => /(^|\/)node_modules\/axe-core(\/|$)/.test(path) },
  { name: "playwright", test: (path) => /(^|\/)node_modules\/(@playwright\/|playwright)/.test(path) },
  { name: "typescript", test: (path) => /(^|\/)node_modules\/typescript(\/|$)/.test(path) },
  { name: "vitest", test: (path) => /(^|\/)node_modules\/(vitest|@vitest)(\/|$)/.test(path) },
  { name: "eslint", test: (path) => /(^|\/)node_modules\/eslint(\/|$)/.test(path) },
]);

/** Names of the forbidden components that `path` (POSIX separators) matches. */
export function forbiddenMatches(path) {
  return FORBIDDEN_PATH_PATTERNS.filter((pattern) => pattern.test(path)).map((pattern) => pattern.name);
}

const SKIPPED_ROOTS = new Set(["/proc", "/sys", "/dev"]);

/** Every file and directory path under `root`, without following symbolic links. */
export function* walkPaths(root, skipped = SKIPPED_ROOTS) {
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (skipped.has(directory)) continue;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = directory === "/" ? `/${entry.name}` : `${directory}/${entry.name}`;
      yield full;
      if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push(full);
    }
  }
}

/** Packages found under the given node_modules folders: "name@version" -> { license, where }. */
export function listPackages(appRoot, bases) {
  const found = new Map();
  const visit = (directory, depth) => {
    if (depth > 12 || !existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === ".bin" || entry.name === ".cache") continue;
      const full = join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        visit(full, depth + 1);
        continue;
      }
      const manifest = join(full, "package.json");
      if (existsSync(manifest)) {
        try {
          const pkg = JSON.parse(readFileSync(manifest, "utf8"));
          if (typeof pkg.name === "string" && typeof pkg.version === "string") {
            const license = typeof pkg.license === "string" ? pkg.license : JSON.stringify(pkg.license ?? pkg.licenses ?? null);
            found.set(`${pkg.name}@${pkg.version}`, { license, where: relative(appRoot, full) });
          }
        } catch {
          // Not a package manifest.
        }
      }
      visit(join(full, "node_modules"), depth + 1);
    }
  };
  for (const base of bases) visit(join(appRoot, base), 0);
  return found;
}

function main() {
  const appRoot = "/app";
  const lines = [];
  const say = (line) => {
    lines.push(line);
    console.log(line);
  };

  const packages = listPackages(appRoot, ["node_modules", "apps/web/node_modules"]);
  const byLicense = {};
  for (const { license } of packages.values()) byLicense[license] = (byLicense[license] ?? 0) + 1;
  say(`application packages: ${String(packages.size)}`);
  say(`licenses: ${JSON.stringify(Object.fromEntries(Object.entries(byLicense).sort()))}`);
  for (const [id, { license }] of [...packages.entries()].sort()) say(`  ${id} ${license}`);

  let scanned = 0;
  const hits = [];
  const nativeAddons = [];
  for (const path of walkPaths("/")) {
    scanned += 1;
    const lower = path.toLowerCase();
    const matches = forbiddenMatches(lower);
    if (matches.length > 0) hits.push({ path, matches });
    if (lower.endsWith(".node")) nativeAddons.push(path);
  }
  say(`image paths scanned: ${String(scanned)}`);
  say(`native add-ons (*.node) in the image: ${nativeAddons.length === 0 ? "none" : nativeAddons.join(", ")}`);
  say(`forbidden components (sharp, @img, libvips, build and test tools): ${hits.length === 0 ? "none" : String(hits.length)}`);
  for (const hit of hits.slice(0, 50)) say(`  FOUND ${hit.matches.join(", ")}: ${hit.path}`);

  const licenseDir = join(appRoot, "apps/web/public/third-party-licenses");
  const notices = existsSync(licenseDir) ? readdirSync(licenseDir).sort() : [];
  say(`license notices shipped: ${notices.length === 0 ? "MISSING" : notices.join(", ")}`);
  for (const name of notices) {
    const text = readFileSync(join(licenseDir, name), "utf8");
    say(`  ${name}: ${text.split("\n")[0]?.slice(0, 80) ?? ""}`);
  }
  const media = join(appRoot, "apps/web/.next/static/media");
  const fontFiles = existsSync(media) && lstatSync(media).isDirectory() ? readdirSync(media).filter((name) => /\.(woff2?|ttf)$/.test(name)).length : 0;
  say(`font files served: ${String(fontFiles)}`);

  const failed = hits.length > 0 || notices.length === 0;
  say(failed ? "RESULT: FAIL" : "RESULT: PASS");
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
