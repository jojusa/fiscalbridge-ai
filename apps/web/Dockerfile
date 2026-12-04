# syntax=docker/dockerfile:1
#
# FiscalBridge AI Web_App image (task 14.4). Demo with synthetic data. Not production financial software.
#
# Build context: the repository root (the app uses the workspace packages).
#   docker build -f apps/web/Dockerfile -t fiscalbridge-web:local .
#
# Reproducibility: the base image is pinned by digest and the dependencies come from
# package-lock.json through `npm ci`. To update the base, pull the new `node:24-bookworm-slim`,
# copy its digest into NODE_IMAGE and rebuild.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo

# Manifests first: this layer is rebuilt only when a dependency changes.
COPY package.json package-lock.json ./
COPY packages/financial-contracts/package.json packages/financial-contracts/package.json
COPY packages/reconciliation-core/package.json packages/reconciliation-core/package.json
COPY packages/reconciliation-importers/package.json packages/reconciliation-importers/package.json
COPY packages/anomaly-analysis/package.json packages/anomaly-analysis/package.json
COPY packages/reconciliation-application/package.json packages/reconciliation-application/package.json
COPY packages/reconciliation-persistence/package.json packages/reconciliation-persistence/package.json
COPY apps/web/package.json apps/web/package.json
COPY examples/package.json examples/package.json
RUN npm ci --no-audit --no-fund

# Sources. Only what the web app needs: the six domain packages and apps/web. Tests, scripts,
# documentation and reports stay out of the image.
COPY tsconfig.base.json ./
COPY packages packages
# `next build` type-checks the E2E sources of apps/web, and they import the types of the demo data.
COPY scripts/demo-generator/demo-data.mjs scripts/demo-generator/demo-data.d.mts scripts/demo-generator/
COPY apps/web apps/web
# Next.js copies `sharp` (image optimizer; its libvips binary is LGPL-3.0) into the standalone
# output. The app uses no `next/image` and next.config.ts turns the optimizer off, so the last
# command removes it: the image then carries no LGPL component (decision D6).
RUN npx tsc -b \
      packages/financial-contracts \
      packages/reconciliation-core \
      packages/reconciliation-importers \
      packages/anomaly-analysis \
      packages/reconciliation-application \
      packages/reconciliation-persistence \
 && npm run build --workspace=apps/web \
 && rm -rf apps/web/.next/standalone/node_modules/sharp apps/web/.next/standalone/node_modules/@img

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.title="FiscalBridge AI Web_App" \
      org.opencontainers.image.description="Demo with synthetic data. Not production financial software." \
      org.opencontainers.image.licenses="Apache-2.0"

# FISCALBRIDGE_BIND_HOST=0.0.0.0 is explicit on purpose: inside the container the server must accept
# connections on the container interface. What is reachable from the host is decided by the published
# port in compose.yaml (127.0.0.1 only by default). AI stays off: deterministic explanations only.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    FISCALBRIDGE_BIND_HOST=0.0.0.0 \
    AI_MODE=deterministic \
    AI_REAL_PROVIDER_ENABLED=false

WORKDIR /app
# Files belong to root and are read-only for the application user; the app writes nothing to disk
# (P0 persistence is in memory).
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/scripts/serve-standalone.mjs /repo/apps/web/scripts/bind-host.mjs ./apps/web/

# The official image ships the unprivileged user `node` (UID 1000).
USER node
EXPOSE 3000

# A static sample file answers once the server listens, without creating a Demo_Session.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/samples/bank.csv`, { signal: AbortSignal.timeout(4000) }).then((response) => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "apps/web/serve-standalone.mjs"]
