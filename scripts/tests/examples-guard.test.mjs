// Focused tests for the import guard of the examples runner (task 14.1). The guard keeps the
// examples on the financial core: no Next.js, no database driver, no LLM SDK, no apps/web.
import { describe, expect, it } from "vitest";
import { findForbiddenImports, selectExampleFiles } from "../run-examples.mjs";

describe("examples import guard", () => {
  it("allows the core packages, relative files and the permitted Node built-ins", () => {
    const source = [
      'import { add } from "@fiscalbridge/financial-contracts";',
      'import type { Result } from "@fiscalbridge/financial-contracts";',
      'import { importCsv } from "@fiscalbridge/reconciliation-importers";',
      'import { reconcile } from "@fiscalbridge/reconciliation-core";',
      'import { explainDeterministic } from "@fiscalbridge/anomaly-analysis";',
      'import { createRun } from "@fiscalbridge/reconciliation-application";',
      'import { createInMemoryAdapter } from "@fiscalbridge/reconciliation-persistence";',
      'import { readFileSync } from "node:fs";',
      'import { fileURLToPath } from "node:url";',
      'import { helper } from "./helper.js";',
    ].join("\n");
    expect(findForbiddenImports(source)).toEqual([]);
  });

  it.each([
    ["Next.js", 'import { NextResponse } from "next/server";'],
    ["React", 'import React from "react";'],
    ["a PostgreSQL driver", 'import { Pool } from "pg";'],
    ["the web application", 'import { x } from "@fiscalbridge/web";'],
    ["a PostgreSQL client package", 'import postgres from "postgres";'],
    ["an LLM SDK", 'const sdk = await import("openai");'],
    ["a child-process built-in", 'import { spawn } from "node:child_process";'],
  ])("rejects an import of %s", (_label, source) => {
    expect(findForbiddenImports(source)).toHaveLength(1);
  });

  it("selects only example sources", () => {
    expect(selectExampleFiles(["index.ts", "exact-money.ts", "widget.test.ts", "_helper.ts", "notes.md", "reconcile-demo.ts"])).toEqual([
      "exact-money.ts",
      "reconcile-demo.ts",
    ]);
  });
});
