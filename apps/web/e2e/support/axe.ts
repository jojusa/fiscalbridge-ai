import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "@playwright/test";

/*
 * axe-core runner of the accessibility E2E suite (task 12.13, Requirement 11.11).
 *
 * The axe-core source is read from the installed package and evaluated in the
 * page through the DevTools protocol, which is not subject to the page's
 * Content-Security-Policy (the same mechanism @axe-core/playwright uses), so the
 * security headers stay untouched during the tests. Nothing is fetched from the
 * network.
 *
 * `axe-core` must be a devDependency of apps/web. When it is missing the suite
 * fails with an instruction instead of skipping, so a gate can never pass
 * without having run axe.
 */

const require = createRequire(import.meta.url);

let cachedSource: string | undefined;

function axeSource(): string {
  if (cachedSource !== undefined) return cachedSource;
  let file: string;
  try {
    file = require.resolve("axe-core");
  } catch {
    throw new Error("axe-core is not installed. Add it with: npm install --save-dev axe-core --workspace=apps/web");
  }
  cachedSource = readFileSync(file, "utf8");
  return cachedSource;
}

export interface AxeNode {
  readonly target: readonly string[];
  readonly html: string;
}

export interface AxeViolation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: readonly AxeNode[];
}

/** WCAG 2.2 A and AA rules plus axe's best-practice rules. */
const RULE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/** Every axe violation on the current page of `page`. */
export async function runAxe(page: Page): Promise<readonly AxeViolation[]> {
  await page.evaluate(axeSource());
  return page.evaluate(async (tags) => {
    interface RawResult {
      readonly violations: readonly {
        readonly id: string;
        readonly impact?: string | null;
        readonly help: string;
        readonly nodes: readonly { readonly target: readonly unknown[]; readonly html: string }[];
      }[];
    }
    const axe = (window as unknown as { readonly axe: { run: (context: Document, options: object) => Promise<RawResult> } }).axe;
    const result = await axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] });
    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact ?? null,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({ target: node.target.map(String), html: node.html.slice(0, 200) })),
    }));
  }, RULE_TAGS);
}

const BLOCKING_IMPACTS: ReadonlySet<string> = new Set(["serious", "critical"]);

/** Violations that fail the gate: serious or critical. */
export function blocking(violations: readonly AxeViolation[]): readonly AxeViolation[] {
  return violations.filter((violation) => violation.impact !== null && BLOCKING_IMPACTS.has(violation.impact));
}

/** One line per violation, for failure messages and annotations. */
export function describe(violation: AxeViolation): string {
  const first = violation.nodes[0];
  return `${violation.id} (${violation.impact ?? "n/a"}): ${violation.help} [${String(violation.nodes.length)} nodes, first: ${first?.target.join(" ") ?? "?"}]`;
}
