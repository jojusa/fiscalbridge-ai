#!/usr/bin/env node
// Container entry point: starts the Next.js standalone server that sits next to this file.
//
// `start-standalone.mjs` is for the repository (it completes the build output first and needs
// `.next/` and `public/` of the source tree). This script is for the Docker image, where the build
// already copied everything into one read-only folder: it changes no file, it only checks the
// network interface and starts `server.js`.
//
// The interface comes from FISCALBRIDGE_BIND_HOST only (`bind-host.mjs`, same rules as the other
// start scripts). An inherited HOSTNAME is overwritten, never used: container runtimes set it to the
// container ID, which would bind to one interface by accident.
//
// Usage: FISCALBRIDGE_BIND_HOST=0.0.0.0 PORT=3000 node serve-standalone.mjs
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveBindHost } from "./bind-host.mjs";

const server = path.join(path.dirname(fileURLToPath(import.meta.url)), "server.js");

const bind = resolveBindHost(process.env);
if (!bind.ok) {
  console.error(bind.message);
  process.exit(1);
}
if (!existsSync(server)) {
  console.error(`No standalone server at ${server}. Build the image with apps/web/Dockerfile.`);
  process.exit(1);
}

process.env.HOSTNAME = bind.host;
process.env.NEXT_TELEMETRY_DISABLED = "1";
if (bind.allInterfaces) console.warn(`Listening on all interfaces (${bind.host}) because FISCALBRIDGE_BIND_HOST is set.`);
await import(pathToFileURL(server).href);
