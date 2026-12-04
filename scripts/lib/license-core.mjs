// License policy core (Requirements 18.1 and 19.6; task 14.2).
//
// Evaluates the SPDX expression of every installed package against
// scripts/license-allowlist.json. Provisional licenses never pass on policy alone: each
// package needs a recorded review (name, version, license, reviewer, date and the
// obligations checked). Unknown, unparsable and denied licenses fail.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, sha256Hex } from "./common.mjs";

export const STATUS = Object.freeze({
  ALLOWED: "allowed",
  PROVISIONAL_REVIEWED: "provisional-reviewed",
  PROVISIONAL_UNREVIEWED: "provisional-unreviewed",
  UNKNOWN: "unknown",
  DENIED: "denied",
});
export const PASSING_STATUSES = new Set([STATUS.ALLOWED, STATUS.PROVISIONAL_REVIEWED]);

// Severity grows with risk. AND keeps the worst operand, OR keeps the best one.
const STATUS_BY_SEVERITY = Object.freeze([
  STATUS.ALLOWED,
  STATUS.PROVISIONAL_REVIEWED,
  STATUS.PROVISIONAL_UNREVIEWED,
  STATUS.UNKNOWN,
  STATUS.DENIED,
]);
const SEVERITY = Object.freeze(Object.fromEntries(STATUS_BY_SEVERITY.map((status, index) => [status, index])));
const DENIED_PATTERNS = Object.freeze([/^A?GPL-/, /^SSPL-/, /^BUSL-/, /^Commons-Clause/, /^CC-BY-(?:NC|SA|ND)/]);
const OPERATORS = new Set(["AND", "OR", "WITH"]);
const LICENSE_ID = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const NODE_MODULES = "node_modules/";

/** Raised for a license expression that is not valid SPDX. The license is then unknown. */
export class SpdxSyntaxError extends Error {
  constructor(message) {
    super(message);
    this.name = "SpdxSyntaxError";
  }
}

/** Raised when the license policy file or a review record is malformed. */
export class PolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = "PolicyError";
  }
}

/**
 * Parses an SPDX expression into { op: "ID", id } | { op: "WITH", id, exception } |
 * { op: "AND" | "OR", args }. AND binds tighter than OR, as in SPDX.
 */
export function parseSpdx(expression) {
  const tokens = expression.replace(/[()]/g, " $& ").trim().split(/\s+/);
  if (tokens[0] === "") throw new SpdxSyntaxError("empty expression");
  let position = 0;
  const peek = () => tokens[position];
  const take = () => {
    const token = tokens[position];
    position += 1;
    return token;
  };
  const parseOr = () => {
    let node = parseAnd();
    while (peek() === "OR") {
      take();
      node = { op: "OR", args: [node, parseAnd()] };
    }
    return node;
  };
  const parseAnd = () => {
    let node = parseAtom();
    while (peek() === "AND") {
      take();
      node = { op: "AND", args: [node, parseAtom()] };
    }
    return node;
  };
  const parseAtom = () => {
    const token = take();
    if (token === undefined) throw new SpdxSyntaxError("unexpected end of expression");
    if (token === "(") {
      const inner = parseOr();
      if (take() !== ")") throw new SpdxSyntaxError("missing closing parenthesis");
      return inner;
    }
    if (!LICENSE_ID.test(token) || OPERATORS.has(token)) throw new SpdxSyntaxError(`unexpected token ${token}`);
    if (peek() === "WITH") {
      take();
      const exception = take();
      if (exception === undefined || !LICENSE_ID.test(exception) || OPERATORS.has(exception)) {
        throw new SpdxSyntaxError("WITH needs an exception identifier");
      }
      return { op: "WITH", id: token, exception };
    }
    return { op: "ID", id: token };
  };
  const tree = parseOr();
  if (position !== tokens.length) throw new SpdxSyntaxError("unexpected trailing tokens");
  return tree;
}

function collectIds(node, out = []) {
  if (node.op === "ID" || node.op === "WITH") out.push(node.id);
  else for (const arg of node.args) collectIds(arg, out);
  return out;
}

function statusOfId(id, policy, reviewedIds) {
  if (policy.allowed.has(id)) return STATUS.ALLOWED;
  if (policy.provisional.has(id)) {
    return reviewedIds.has(id) ? STATUS.PROVISIONAL_REVIEWED : STATUS.PROVISIONAL_UNREVIEWED;
  }
  if (DENIED_PATTERNS.some((pattern) => pattern.test(id))) return STATUS.DENIED;
  return STATUS.UNKNOWN;
}

function severityOf(node, policy, reviewedIds) {
  if (node.op === "AND") return Math.max(...node.args.map((arg) => severityOf(arg, policy, reviewedIds)));
  if (node.op === "OR") return Math.min(...node.args.map((arg) => severityOf(arg, policy, reviewedIds)));
  if (node.op === "WITH") return SEVERITY[STATUS.UNKNOWN];
  return SEVERITY[statusOfId(node.id, policy, reviewedIds)];
}

/**
 * Evaluates one license expression. `reviewedIds` holds the provisional licenses that have a
 * recorded review for this package and version. Returns { status, components, reason }.
 */
export function evaluateLicense(expression, policy, reviewedIds = new Set()) {
  if (typeof expression !== "string" || expression.trim() === "") {
    return { status: STATUS.UNKNOWN, components: [], reason: "no license declared" };
  }
  let tree;
  try {
    tree = parseSpdx(expression.trim());
  } catch (error) {
    if (error instanceof SpdxSyntaxError) {
      return { status: STATUS.UNKNOWN, components: [], reason: `not a valid SPDX expression (${error.message})` };
    }
    throw error;
  }
  const status = STATUS_BY_SEVERITY[severityOf(tree, policy, reviewedIds)] ?? STATUS.UNKNOWN;
  const components = [...new Set(collectIds(tree))];
  const blocking = components.filter((id) => !PASSING_STATUSES.has(statusOfId(id, policy, reviewedIds)));
  let reason = "";
  if (status === STATUS.PROVISIONAL_UNREVIEWED) reason = `needs a recorded review: ${blocking.join(", ")}`;
  else if (status === STATUS.DENIED) reason = `denied by policy: ${blocking.join(", ")}`;
  else if (status === STATUS.UNKNOWN) reason = `not in the allowlist: ${blocking.join(", ") || expression}`;
  return { status, components, reason };
}

/** Validates scripts/license-allowlist.json and returns the policy used by the evaluation. */
export function loadPolicy(document) {
  if (!isRecord(document) || document.version !== 1) {
    throw new PolicyError("license allowlist must be an object with version 1");
  }
  const allowed = idList(document.allowed, "allowed");
  const provisional = idList(document.provisional, "provisional");
  const overlap = allowed.filter((id) => provisional.includes(id));
  if (overlap.length > 0) throw new PolicyError(`listed as both allowed and provisional: ${overlap.join(", ")}`);
  if (!isRecord(document.obligations)) throw new PolicyError("obligations must map every listed license to its text");
  for (const id of [...allowed, ...provisional]) {
    const text = document.obligations[id];
    if (typeof text !== "string" || text.trim().length < 10) {
      throw new PolicyError(`missing distribution obligations for ${id}`);
    }
  }
  const reviewList = document.reviews === undefined ? [] : document.reviews;
  if (!Array.isArray(reviewList)) throw new PolicyError("reviews must be an array");
  const reviews = reviewList.map((review, index) => parseReview(review, index, provisional));
  return Object.freeze({
    allowed: new Set(allowed),
    provisional: new Set(provisional),
    obligations: new Map(Object.entries(document.obligations)),
    reviews,
  });
}

function parseReview(review, index, provisional) {
  const where = `review ${String(index)}`;
  if (!isRecord(review)) throw new PolicyError(`${where}: must be an object`);
  const { name, version, license, reviewer, date, obligationsChecked } = review;
  if (typeof name !== "string" || name === "") throw new PolicyError(`${where}: name is required`);
  if (typeof version !== "string" || version === "") throw new PolicyError(`${where}: version is required`);
  if (typeof license !== "string" || !provisional.includes(license)) {
    throw new PolicyError(`${where}: only provisional licenses take a review record`);
  }
  if (typeof reviewer !== "string" || reviewer.trim() === "") throw new PolicyError(`${where}: reviewer is required`);
  if (typeof date !== "string" || !DATE_PATTERN.test(date)) throw new PolicyError(`${where}: date must be YYYY-MM-DD`);
  if (!Array.isArray(obligationsChecked) || obligationsChecked.length === 0 || !obligationsChecked.every((item) => typeof item === "string" && item.trim() !== "")) {
    throw new PolicyError(`${where}: obligationsChecked must list the obligations reviewed`);
  }
  return Object.freeze({ name, version, license, reviewer, date, obligationsChecked: Object.freeze([...obligationsChecked]) });
}

function idList(value, label) {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && LICENSE_ID.test(item))) {
    throw new PolicyError(`${label} must be an array of SPDX license identifiers`);
  }
  if (new Set(value).size !== value.length) throw new PolicyError(`${label} contains duplicates`);
  return [...value];
}

/** Licenses that have a recorded review for this package name and version. */
export function reviewedIdsFor(policy, name, version) {
  return new Set(policy.reviews.filter((review) => review.name === name && review.version === version).map((review) => review.license));
}

/** Reads package-lock.json. The hash is recorded in every report to tie results to one lockfile. */
export function readLockfile(root) {
  const text = readFileSync(join(root, "package-lock.json"), "utf8");
  return { sha256: sha256Hex(text), packages: JSON.parse(text).packages ?? {} };
}

/** Name of the package installed at a lockfile key such as "node_modules/a/node_modules/b". */
export function packageNameOf(key) {
  const index = key.lastIndexOf(NODE_MODULES);
  return index === -1 ? key : key.slice(index + NODE_MODULES.length);
}

/**
 * Builds the dependency inventory from the lockfile and the installed manifests.
 * kind: "direct" when a root or workspace manifest declares the package, else "transitive".
 * scope: "development" when the lockfile marks the package dev-only, else "runtime".
 * optional: the lockfile marks the package optional (platform-specific binaries, for example).
 */
export function collectInventory(root, lock) {
  const packages = lock.packages;
  const directNames = new Set();
  const requiredBy = new Map();
  for (const [key, entry] of Object.entries(packages)) {
    const owner = key === "" ? "(root)" : typeof entry.name === "string" ? entry.name : packageNameOf(key);
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const child of Object.keys(entry[field] ?? {})) {
        if (!key.startsWith(NODE_MODULES) && !child.startsWith("@fiscalbridge/")) directNames.add(child);
        const parents = requiredBy.get(child) ?? new Set();
        parents.add(owner);
        requiredBy.set(child, parents);
      }
    }
  }
  const entries = [];
  for (const [key, entry] of Object.entries(packages)) {
    if (!key.startsWith(NODE_MODULES) || entry.link === true) continue;
    const name = packageNameOf(key);
    const manifestPath = join(root, key, "package.json");
    const installed = existsSync(manifestPath);
    const manifest = installed ? readJsonFile(manifestPath) : undefined;
    entries.push({
      name,
      version: String(entry.version ?? manifest?.version ?? ""),
      installed,
      license: manifest === undefined ? null : declaredLicenseOf(manifest),
      kind: key === `${NODE_MODULES}${name}` && directNames.has(name) ? "direct" : "transitive",
      scope: entry.dev === true ? "development" : "runtime",
      optional: entry.optional === true,
      requiredBy: [...(requiredBy.get(name) ?? [])].sort(),
    });
  }
  return entries.sort((a, b) => a.scope.localeCompare(b.scope) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function declaredLicenseOf(manifest) {
  if (typeof manifest.license === "string") return manifest.license;
  if (isRecord(manifest.license) && typeof manifest.license.type === "string") return manifest.license.type;
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses.map((item) => (isRecord(item) && typeof item.type === "string" ? item.type : null));
    if (types.length > 0 && types.every((type) => type !== null)) return types.join(" OR ");
  }
  return null;
}

/** Adds the evaluation to each installed entry. Packages that are not installed are not evaluated. */
export function evaluateInventory(entries, policy) {
  return entries.map((entry) => ({
    ...entry,
    evaluation: entry.installed ? evaluateLicense(entry.license, policy, reviewedIdsFor(policy, entry.name, entry.version)) : null,
  }));
}

/** Distribution obligations for every license component of an evaluated package. */
export function obligationsFor(evaluation, policy) {
  if (evaluation === null) return [];
  const texts = evaluation.components.map((id) => policy.obligations.get(id) ?? `${id}: no policy entry, review required before distribution.`);
  return [...new Set(texts)];
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
