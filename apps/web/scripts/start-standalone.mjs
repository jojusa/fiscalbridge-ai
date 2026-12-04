#!/usr/bin/env node
// Starts the production build through the Next.js standalone server.
//
// Used by the Playwright E2E suite (`playwright.config.ts` webServer). It
// first completes the standalone output (`prepare-standalone.mjs`, copies the
// client assets and `public/`), then loads `.next/standalone/apps/web/server.js`
// in this process. That server reads PORT and HOSTNAME, forces
// NODE_ENV=production and changes the working directory to its own folder, so
// the instant demo finds `public/samples/*.csv` there. It runs until the
// process is stopped (Playwright stops it after the tests).
//
// The server listens on 127.0.0.1 unless FISCALBRIDGE_BIND_HOST selects
// another allowed interface (`bind-host.mjs`; 0.0.0.0 only when set
// explicitly). An inherited HOSTNAME is overwritten, never used: shells and
// container runtimes set it to the machine or container name.
//
// Telemetry is disabled for the server process. Run `npm run build` first.
//
// Usage: PORT=3210 node scripts/start-standalone.mjs
//        FISCALBRIDGE_BIND_HOST=0.0.0.0 PORT=3000 node scripts/start-standalone.mjs

import { pathToFileURL } from "node:url";
import { resolveBindHost } from "./bind-host.mjs";
import { prepareStandalone, standaloneServer } from "./prepare-standalone.mjs";

const bind = resolveBindHost(process.env);
if (!bind.ok) {
  console.error(bind.message);
  process.exit(1);
}

const problem = prepareStandalone();
if (problem !== undefined) {
  console.error(problem);
  process.exit(1);
}

process.env.HOSTNAME = bind.host;
if (bind.allInterfaces) console.warn(`Listening on all interfaces (${bind.host}) because FISCALBRIDGE_BIND_HOST is set.`);
process.env.NEXT_TELEMETRY_DISABLED = "1";
await import(pathToFileURL(standaloneServer).href);
