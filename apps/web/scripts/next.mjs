#!/usr/bin/env node
// Runs the Next.js CLI with telemetry disabled, on every platform.
//
// `NEXT_TELEMETRY_DISABLED=1 next build` does not work in Windows shells, so the
// package scripts call this wrapper instead. It sets the variable for the child
// process only and forwards the arguments and the exit code unchanged.
//
// `dev` and `start` listen on 127.0.0.1 unless FISCALBRIDGE_BIND_HOST selects
// another allowed interface (`bind-host.mjs`). An explicit `--hostname` / `-H`
// argument also counts as explicit configuration and is passed through.
//
// Usage: node scripts/next.mjs <next command> [...args]   (for example `build`)

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolveBindHost } from "./bind-host.mjs";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");

const args = process.argv.slice(2);
if (args[0] === "dev" || args[0] === "start") {
  const explicitHost = args.some((arg) => arg === "-H" || arg === "--hostname" || arg.startsWith("--hostname="));
  if (!explicitHost) {
    const bind = resolveBindHost(process.env);
    if (!bind.ok) {
      console.error(bind.message);
      process.exit(1);
    }
    args.push("--hostname", bind.host);
  }
}

const child = spawn(process.execPath, [nextBin, ...args], {
  stdio: "inherit",
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
});

child.on("error", (error) => {
  console.error(`Could not start the Next.js CLI: ${error.message}`);
  process.exitCode = 1;
});

// A child killed by a signal has no exit code: report failure.
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
