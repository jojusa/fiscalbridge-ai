// Focused tests for the license policy and the dependency inventory (task 14.2).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REPO_ROOT, readJsonFile } from "../lib/common.mjs";
import {
  PolicyError,
  STATUS,
  SpdxSyntaxError,
  collectInventory,
  evaluateLicense,
  loadPolicy,
  parseSpdx,
  reviewedIdsFor,
} from "../lib/license-core.mjs";

const POLICY_DOCUMENT = {
  version: 1,
  allowed: ["MIT", "Apache-2.0"],
  provisional: ["OFL-1.1", "LGPL-3.0-or-later"],
  obligations: {
    MIT: "Keep the copyright and permission notice.",
    "Apache-2.0": "Keep the LICENSE file and any NOTICE text.",
    "OFL-1.1": "Ship the license text with font files. Requires review.",
    "LGPL-3.0-or-later": "Ship the license text and allow relinking. Requires review.",
  },
  reviews: [],
};
const policy = loadPolicy(POLICY_DOCUMENT);

describe("SPDX parsing", () => {
  it("gives AND precedence over OR", () => {
    expect(parseSpdx("A AND B OR C")).toEqual({
      op: "OR",
      args: [
        { op: "AND", args: [{ op: "ID", id: "A" }, { op: "ID", id: "B" }] },
        { op: "ID", id: "C" },
      ],
    });
  });

  it("parses parentheses and WITH exceptions", () => {
    expect(parseSpdx("(A OR B) AND C").op).toBe("AND");
    expect(parseSpdx("GPL-2.0 WITH Classpath-exception-2.0")).toEqual({
      op: "WITH",
      id: "GPL-2.0",
      exception: "Classpath-exception-2.0",
    });
  });

  it.each(["", "MIT AND", "SEE LICENSE IN LICENSE.md", "(MIT", "MIT)"])("rejects %j", (expression) => {
    expect(() => parseSpdx(expression)).toThrow(SpdxSyntaxError);
  });
});

describe("license evaluation", () => {
  it("allows licenses on the allowlist, and OR keeps the best operand", () => {
    expect(evaluateLicense("MIT", policy).status).toBe(STATUS.ALLOWED);
    expect(evaluateLicense("Apache-2.0 OR GPL-3.0-only", policy).status).toBe(STATUS.ALLOWED);
  });

  it("requires a recorded review for provisional licenses", () => {
    const unreviewed = evaluateLicense("OFL-1.1", policy);
    expect(unreviewed.status).toBe(STATUS.PROVISIONAL_UNREVIEWED);
    expect(unreviewed.reason).toContain("needs a recorded review");
    expect(evaluateLicense("OFL-1.1", policy, new Set(["OFL-1.1"])).status).toBe(STATUS.PROVISIONAL_REVIEWED);
  });

  it("keeps the worst operand of an AND expression", () => {
    const expression = "Apache-2.0 AND LGPL-3.0-or-later";
    expect(evaluateLicense(expression, policy).status).toBe(STATUS.PROVISIONAL_UNREVIEWED);
    expect(evaluateLicense(expression, policy, new Set(["LGPL-3.0-or-later"])).status).toBe(STATUS.PROVISIONAL_REVIEWED);
  });

  it("denies copyleft licenses that the policy does not allow", () => {
    expect(evaluateLicense("GPL-3.0-only", policy).status).toBe(STATUS.DENIED);
    expect(evaluateLicense("MIT AND GPL-3.0-only", policy).status).toBe(STATUS.DENIED);
  });

  it.each([
    ["no license", null],
    ["an unknown identifier", "Foo-1.0"],
    ["an exception clause", "MIT WITH Classpath-exception-2.0"],
    ["a license outside the policy", "LGPL-2.1-only"],
    ["a free-text license", "SEE LICENSE IN LICENSE.md"],
  ])("fails closed for %s", (_label, expression) => {
    expect(evaluateLicense(expression, policy).status).toBe(STATUS.UNKNOWN);
  });
});

describe("policy validation", () => {
  it("loads the shipped policy and treats OFL-1.1 as provisional", () => {
    const shipped = loadPolicy(readJsonFile(join(REPO_ROOT, "scripts", "license-allowlist.json")));
    expect(shipped.provisional.has("OFL-1.1")).toBe(true);
    expect(shipped.allowed.has("MIT")).toBe(true);
    // Pinned list of reviews. A new review must be added here on purpose, so a provisional license
    // never passes by editing the allowlist alone. OFL-1.1, MPL-2.0 and CC-BY-4.0: accepted by the owner
    // (FB-PACK-PORT-01, FB-CERT-01). LGPL-3.0-or-later: installed sharp binaries that are not distributed
    // (removed from the image); the owner accepted these records on 2026-12-03 (FB-FINAL-01).
    expect(shipped.reviews.map((review) => `${review.name}@${review.version} ${review.license}`)).toEqual([
      "axe-core@4.14.1 MPL-2.0",
      "lightningcss@1.33.0 MPL-2.0",
      "lightningcss-win32-x64-msvc@1.33.0 MPL-2.0",
      "lightningcss-linux-x64-gnu@1.33.0 MPL-2.0",
      "@fontsource-variable/inter@5.3.0 OFL-1.1",
      "@fontsource-variable/space-grotesk@5.3.0 OFL-1.1",
      "@fontsource/ibm-plex-mono@5.3.0 OFL-1.1",
      "caniuse-lite@1.0.30001829 CC-BY-4.0",
      "@img/sharp-win32-x64@0.35.6 LGPL-3.0-or-later",
      "@img/sharp-libvips-linux-x64@1.3.5 LGPL-3.0-or-later",
      "@img/sharp-wasm32@0.35.6 LGPL-3.0-or-later",
    ]);
    for (const review of shipped.reviews) {
      expect(review.reviewer).not.toBe("");
      expect(review.obligationsChecked.length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["an identifier listed as both allowed and provisional", { ...POLICY_DOCUMENT, provisional: ["MIT"] }],
    ["an allowed license without obligations", { ...POLICY_DOCUMENT, obligations: { "Apache-2.0": "Keep the LICENSE file." } }],
    [
      "a review of a license that is not provisional",
      { ...POLICY_DOCUMENT, reviews: [{ name: "x", version: "1.0.0", license: "MIT", reviewer: "owner", date: "2026-12-02", obligationsChecked: ["notice"] }] },
    ],
    [
      "a review without a reviewer",
      { ...POLICY_DOCUMENT, reviews: [{ name: "x", version: "1.0.0", license: "OFL-1.1", reviewer: "", date: "2026-12-02", obligationsChecked: ["license text"] }] },
    ],
  ])("rejects %s", (_label, document) => {
    expect(() => loadPolicy(document)).toThrow(PolicyError);
  });

  it("applies a review record to one package name and version only", () => {
    const reviewed = loadPolicy({
      ...POLICY_DOCUMENT,
      reviews: [{ name: "@fontsource/x", version: "5.3.0", license: "OFL-1.1", reviewer: "owner", date: "2026-12-02", obligationsChecked: ["license text", "reserved font names"] }],
    });
    expect(reviewedIdsFor(reviewed, "@fontsource/x", "5.3.0").has("OFL-1.1")).toBe(true);
    expect(reviewedIdsFor(reviewed, "@fontsource/x", "5.4.0").has("OFL-1.1")).toBe(false);
  });
});

describe("dependency inventory", () => {
  const roots = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function lockfileFixture() {
    const root = mkdtempSync(join(tmpdir(), "fb-inventory-"));
    roots.push(root);
    const install = (dir, manifest) => {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "package.json"), JSON.stringify(manifest));
    };
    install("node_modules/a", { name: "a", version: "1.0.0", license: "MIT" });
    install("node_modules/b", { name: "b", version: "2.0.0", license: { type: "OFL-1.1" } });
    install("node_modules/b/node_modules/d", { name: "d", version: "3.0.0", license: "Apache-2.0" });
    const lock = {
      packages: {
        "": { dependencies: { a: "1.0.0", "@fiscalbridge/x": "0.0.0" }, devDependencies: { b: "2.0.0" } },
        "node_modules/a": { version: "1.0.0" },
        "node_modules/b": { version: "2.0.0", dev: true, dependencies: { d: "3.0.0" } },
        "node_modules/b/node_modules/d": { version: "3.0.0", dev: true },
        "node_modules/c": { version: "4.0.0", optional: true },
        "node_modules/@fiscalbridge/x": { version: "0.0.0", link: true },
      },
    };
    return { root, lock: { packages: lock.packages } };
  }

  it("classifies direct, transitive, optional and development packages", () => {
    const { root, lock } = lockfileFixture();
    const entries = collectInventory(root, lock);
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(Object.keys(byName).sort()).toEqual(["a", "b", "c", "d"]);
    expect(byName.a).toMatchObject({ kind: "direct", scope: "runtime", installed: true, license: "MIT" });
    expect(byName.b).toMatchObject({ kind: "direct", scope: "development", license: "OFL-1.1" });
    expect(byName.d).toMatchObject({ kind: "transitive", scope: "development", requiredBy: ["b"] });
    expect(byName.c).toMatchObject({ installed: false, optional: true, license: null });
  });
});
