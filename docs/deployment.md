# Deployment

> Demo with synthetic data. Not production financial software. P0 keeps every record in the memory of one Node.js process: data is lost when the process stops, and there is one instance only.

This page lists the exact commands to install, run and package the Web_App locally, and how to prepare an HTTPS reverse proxy. Nothing here deploys to an external host, and nothing needs access to existing infrastructure.

## Requirements

- Node.js 24 or later and npm (the repository pins nothing older: `engines.node` is `>=24`).
- For the container: Docker with Compose v2 or later (tested with Docker 29.6.2 and Compose 5.3.1).
- For the browser tests: Chromium for Playwright (`npx playwright install chromium`, once).

## Install

```bash
npm ci
```

`npm ci` installs exactly what `package-lock.json` lists. Use it, not `npm install`, so the dependency tree is the one that was reviewed. The lockfile includes the accessibility test tool `axe-core` (a development dependency of `apps/web`, MPL-2.0, not part of the build output or the image).

## Run locally with Node.js

```bash
npm run build                                  # compiles the packages and the Next.js standalone build
npm run start --workspace=apps/web             # http://127.0.0.1:3000 (PORT=3000 by default)
```

Development server with reload: `npm run dev --workspace=apps/web`.

PowerShell:

```powershell
$env:PORT = "3100"; npm run start --workspace=apps/web
```

## Run with Docker Compose

```bash
docker compose up --build -d      # build the image and start the service
docker compose ps                 # wait for STATUS "healthy" (about 20 seconds)
# open http://127.0.0.1:3000
docker compose logs -f            # follow the log; Ctrl+C leaves it running
docker compose down               # stop and remove the container and its network
```

Settings come from the shell or from a `.env` file next to `compose.yaml`. To use a file with another name: `docker compose --env-file .env.local up -d`. Start from `.env.example`; never commit the real file.

| Variable | Default | Meaning |
|---|---|---|
| `FISCALBRIDGE_HOST_BIND` | `127.0.0.1` | Host address the container port is published on. `127.0.0.1` means this machine only. Use `0.0.0.0` only on purpose |
| `FISCALBRIDGE_HOST_PORT` | `3000` | Host port |
| `FISCALBRIDGE_IMAGE_TAG` | `local` | Image tag |
| `FISCALBRIDGE_INSECURE_COOKIES` | `false` | See "Cookies and HTTPS" |
| `AI_MODE` | `deterministic` | `deterministic`, or `simulated` for the local mock labelled "Simulated AI". `real` stays off until the owner authorizes provider, model, key and budget |
| `AI_REAL_PROVIDER_ENABLED` | `false` | Keep `false` in `compose.yaml`. Real AI is switched on only by the separate `compose.ai-real.yaml` override and the steps in [`ai-real.md`](ai-real.md) |

### What the image and the service set

- **Image** (`apps/web/Dockerfile`): two stages. The build stage uses `npm ci` and builds the six packages and `apps/web`. The runtime stage holds only the Next.js standalone output (measured: 393 MB on disk, 95 MB compressed). The base image `node:24-bookworm-slim` is pinned by digest, so a rebuild uses the same base. To update it: `docker pull node:24-bookworm-slim`, copy the new digest into `ARG NODE_IMAGE`, rebuild.
- **User:** the unprivileged user `node` (UID 1000). Application files belong to root and are read-only for it.
- **Listening:** `FISCALBRIDGE_BIND_HOST=0.0.0.0` is set explicitly inside the container so the server accepts connections on the container interface. Reachability from the host is decided only by the published port in `compose.yaml`, which defaults to `127.0.0.1`. Without `FISCALBRIDGE_BIND_HOST` the server listens on `127.0.0.1`, and any value outside the allowed list stops it at start.
- **Health check:** `GET /samples/bank.csv` on the container port every 30 seconds (a static file: it creates no session). `docker compose ps` shows `healthy`.
- **Limits** (`compose.yaml`): 1 GiB memory (the Node heap is capped at 768 MiB), 1 CPU, 256 processes.
- **Hardening:** read-only root file system with a 16 MiB memory-backed `/tmp`, all Linux capabilities dropped, `no-new-privileges`, an init process for signal handling, restart on failure up to 5 times.
- **Names:** project `fiscalbridge-ai`, service `fiscalbridge-web`, network `fiscalbridge-net`. The file creates no volume.

Measured on the development machine: the container reached `healthy`, the instant demo and every screen answered 200, and idle memory after the demo was about 82 MiB. These numbers are from one run, not a benchmark.

## HTTPS reverse proxy (prepared, not deployed)

The app speaks plain HTTP. TLS belongs to a reverse proxy on the same host. This section only prepares for it: no proxy is installed or started by this repository.

Setup:

1. Keep `FISCALBRIDGE_HOST_BIND=127.0.0.1`, so only the proxy can reach the app.
2. Leave `FISCALBRIDGE_INSECURE_COOKIES=false`. The session cookie is `Secure`, `HttpOnly` and `SameSite=Lax`, and the browser sends it only over HTTPS.
3. The proxy must:
   - terminate TLS and forward to `127.0.0.1:<FISCALBRIDGE_HOST_PORT>`;
   - **keep the original `Host` header.** State-changing requests are rejected with `403 CROSS_SITE_REQUEST_REJECTED` when the `Origin` header does not match `Host`;
   - allow request bodies of at least 2 MB + 64 KB (the app answers `413 PAYLOAD_TOO_LARGE` above that);
   - not change or add `Content-Security-Policy`, `X-Content-Type-Options` or `Referrer-Policy`; the app sets them per request, and the CSP carries a nonce;
   - add `Strict-Transport-Security` (the app does not).
4. Run one instance only. Data lives in the process memory, so a second instance behind a balancer would show different data on each request.
5. Set `FISCALBRIDGE_TRUSTED_PROXY_HOPS=1` (one proxy) to turn on the per-client session-creation limit. Do this only when step 1 holds: the app must be reachable exclusively through the proxy, because a client that reaches the app directly can write any `X-Forwarded-For` value. The proxy must append the client address to `X-Forwarded-For` (Caddy does this by default; nginx needs the `X-Forwarded-For` line below).

### Session availability limits

The demo stores everything in one process, so the number of Demo_Sessions is capped. These limits apply together:

| Limit | Value | Configured by |
|---|---|---|
| Max_Active_Sessions | 100 per process | fixed (Capacity_Limits) |
| Session_TTL (inactivity before a session and its data are erased) | 30 minutes | `FISCALBRIDGE_SESSION_TTL_MINUTES` (5 to 1440) |
| Sweeper | every minute, at most 1,000 sessions per tick | fixed |
| New sessions, whole process | 30 per minute | fixed |
| New sessions per client | 5 per 10 minutes | active only with `FISCALBRIDGE_TRUSTED_PROXY_HOPS` ≥ 1 |
| Activity protection window | 10 minutes | `FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES` (1 to the TTL) |
| Deletion audit records kept for erased sessions | 1,000 most recent | fixed (Capacity_Limits `maxRetainedDeletionRecords`) |
| Audit records per live session / in the process | 2,000 / 50,000 | fixed (Capacity_Limits `maxAuditRecordsPerSession`, `maxStoredAuditRecords`); a full session rejects audited operations with `429 SESSION_LIMIT_EXCEEDED` until the user selects "Delete my data" |

A session is created only when a request stores data (instant demo or an import). Page visits and read requests never take a slot. When all 100 slots are taken, the app first erases sessions past the TTL, then the single least recently active session that has been idle at least the protection window. A session used within the protection window is never erased. If no session qualifies, the request gets `503 CAPACITY_EXCEEDED` and no existing data changes.

`X-Forwarded-For` is read only when `FISCALBRIDGE_TRUSTED_PROXY_HOPS` is at least 1, and then only the entry that many positions from the right (the address the outermost trusted proxy saw). `X-Real-IP`, `Forwarded` and CDN headers are never read. Requests without a usable address share one per-client bucket. An IPv6 client is counted by its /64 network, so changing the host part of the address does not give it a new allowance, and an IPv4-mapped IPv6 address counts as the IPv4 address it carries. Client addresses are hashed before use and never logged.

Residual risk: without a trusted proxy the app cannot tell clients apart (Next.js route handlers do not expose the socket address), so one client that opens sessions at the process-wide rate and keeps them active can hold every slot after about 4 minutes. With the proxy and `FISCALBRIDGE_TRUSTED_PROXY_HOPS=1`, one address needs more than 3 hours to open 100 sessions; a client with many addresses can still fill the slots. A public deployment needs the proxy, and an exposed demo should add a network-level limit (for example at the proxy) as well.

Caddy (`Caddyfile`), for a host name you own:

```
fiscalbridge.example.test {
    encode zstd gzip
    header Strict-Transport-Security "max-age=31536000"
    request_body {
        max_size 3MB
    }
    reverse_proxy 127.0.0.1:3000
}
```

nginx (inside a `server` block that has your certificate):

```
client_max_body_size 3m;
add_header Strict-Transport-Security "max-age=31536000" always;
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 60s;
}
```

These snippets are examples. They were not run here, because the repository does not touch any existing proxy or certificate. A test checks their text (`deployment-config.test.mjs`): the original `Host` is kept, `X-Forwarded-For` is overwritten with the address the proxy saw, the body limit is 3 MB and HSTS is added.

## Cookies and HTTPS

| Situation | `FISCALBRIDGE_INSECURE_COOKIES` |
|---|---|
| Local run on `http://127.0.0.1` or `http://localhost` | `false`. Browsers treat these addresses as secure contexts and keep a `Secure` cookie. Tested with Chromium |
| Production build served over plain HTTP on another host name, for a local test | `true`, for the test only |
| Behind an HTTPS proxy | `false` |
| Any public deployment | `false`, always |

## Check what you started

```bash
docker compose ps                                           # healthy
curl -sI http://127.0.0.1:3000/ | grep -i -E "content-security-policy|x-content-type|referrer-policy"
docker compose exec fiscalbridge-web id                     # uid=1000(node)
```

## Troubleshooting

- **`all predefined address pools have been fully subnetted`** when starting: the Docker daemon has no free subnet for a new network. Start with the override that uses the default bridge instead:
  ```bash
  docker compose -f compose.yaml -f compose.bridge.yaml up -d --build
  docker compose -f compose.yaml -f compose.bridge.yaml down
  ```
  This is a limit of the machine's Docker setup (many existing networks), not of the app. Freeing networks is your decision; this repository does not remove any.
- **Port already in use:** set `FISCALBRIDGE_HOST_PORT` to a free port.
- **Container restarts and the log shows `FISCALBRIDGE_BIND_HOST must be one of`:** the value is not on the allowed list (`127.0.0.1`, `::1`, `localhost`, `0.0.0.0`, `::`). In a container it has to be `0.0.0.0` or `::`.
- **Login-like loop, the demo starts and the next screen shows an empty state, on plain HTTP:** the browser dropped the `Secure` cookie. See "Cookies and HTTPS".

## Verification commands

| What | Command |
|---|---|
| Compose file is valid | `docker compose config --quiet` |
| Image builds | `docker build -f apps/web/Dockerfile -t fiscalbridge-web:local .` |
| Standalone start script (container entry point) | `npx vitest run --project unit apps/web/test/serve-standalone.test.ts` |
| Deployment defaults (bind address, cookies, proxy hops, AI off, privileges, image contents, proxy examples) | `npx vitest run --config scripts/vitest.tooling.config.mjs scripts/tests/deployment-config.test.mjs` |
| Whole verification gate | `npm run verify` (runs 17 gates; see `scripts/verify.mjs`) |
