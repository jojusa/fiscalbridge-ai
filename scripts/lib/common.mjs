// Shared helpers for the repository tooling in scripts/. Node.js built-ins only.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Absolute path of the repository root. This file lives in scripts/lib/. */
export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** True when `moduleUrl` is the file Node.js was started with. Keeps scripts importable by tests. */
export function isEntryPoint(moduleUrl) {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === moduleUrl;
}

/** SHA-256 of a UTF-8 string as lowercase hex. */
export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Path with forward slashes. */
export function toPosix(path) {
  return path.split("\\").join("/");
}

/** Reads and parses a JSON file. */
export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Writes UTF-8 text, creating parent directories first. */
export function writeTextFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}
