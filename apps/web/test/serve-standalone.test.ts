import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/*
 * FB-PACK-PORT-01: the Docker entry point `scripts/serve-standalone.mjs` follows the same
 * interface rules as the other start scripts. It runs in a temporary folder with a stand-in
 * `server.js` that prints the HOSTNAME it receives, so no Next.js build is needed.
 */
const SCRIPTS = path.resolve(import.meta.dirname, "..", "scripts");
let directory = "";

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "fb-serve-"));
  copyFileSync(path.join(SCRIPTS, "serve-standalone.mjs"), path.join(directory, "serve-standalone.mjs"));
  copyFileSync(path.join(SCRIPTS, "bind-host.mjs"), path.join(directory, "bind-host.mjs"));
  writeFileSync(path.join(directory, "server.js"), 'console.log(`HOSTNAME=${process.env.HOSTNAME ?? ""} TELEMETRY=${process.env.NEXT_TELEMETRY_DISABLED ?? ""}`);\n');
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function run(env: Readonly<Record<string, string>>, script = path.join(directory, "serve-standalone.mjs")) {
  // A minimal environment: only PATH and what the case sets, so the developer's shell cannot change the result.
  const childEnv: NodeJS.ProcessEnv = { NODE_ENV: "production", PATH: process.env.PATH ?? "", ...env };
  const result = spawnSync(process.execPath, [script], { encoding: "utf8", env: childEnv, timeout: 20_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("serve-standalone.mjs", () => {
  it("binds to 127.0.0.1 by default and ignores the HOSTNAME of the container", () => {
    const result = run({ HOSTNAME: "3f9c2a7d1b44" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("HOSTNAME=127.0.0.1 TELEMETRY=1");
  });

  it("listens on all interfaces only when FISCALBRIDGE_BIND_HOST says so, and warns", () => {
    const result = run({ FISCALBRIDGE_BIND_HOST: "0.0.0.0" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("HOSTNAME=0.0.0.0");
    expect(result.stderr).toContain("Listening on all interfaces (0.0.0.0)");
  });

  it("refuses an interface that is not on the allowed list", () => {
    const result = run({ FISCALBRIDGE_BIND_HOST: "198.51.100.10" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FISCALBRIDGE_BIND_HOST must be one of");
    expect(result.stdout).not.toContain("HOSTNAME=");
  });

  it("fails with a clear message when there is no server.js next to it", () => {
    const result = run({}, path.join(SCRIPTS, "serve-standalone.mjs"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No standalone server at");
  });
});
