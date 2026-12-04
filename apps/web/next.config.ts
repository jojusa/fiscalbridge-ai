import path from "node:path";
import type { NextConfig } from "next";

// npm workspaces hoist dependencies to the repository root, so Turbopack and
// output file tracing must treat the repository root as the project root.
const repositoryRoot = path.resolve(import.meta.dirname, "..", "..");

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (task 14.4).
  output: "standalone",
  outputFileTracingRoot: repositoryRoot,
  turbopack: { root: repositoryRoot },
  reactStrictMode: true,
  poweredByHeader: false,
  // No screen uses `next/image`, so the image optimizer is off. Without it nothing needs `sharp`
  // (and its LGPL-3.0 libvips binary), and the Docker image leaves it out (apps/web/Dockerfile).
  // maximumDiskCacheSize 0: Next.js still builds its image cache, and with a disk cache it runs
  // `mkdir .next/cache/images` at startup, which fails on the read-only container file system.
  images: { unoptimized: true, maximumDiskCacheSize: 0 },
  experimental: {
    // `src/proxy.ts` makes Next.js buffer request bodies for the route handlers.
    // Buffer at most MAX_REQUEST_BODY_BYTES + 1 (2 MB + 64 KB + 1 byte; see
    // src/server/http/constants.ts, asserted by security-headers.test.ts): a longer
    // body arrives truncated to one byte over the limit, so the handler's
    // bounded reader still answers 413 PAYLOAD_TOO_LARGE, and memory per request
    // stays bounded instead of the 10 MB default.
    proxyClientMaxBodySize: 2_162_689,
  },
  // Domain packages ship compiled ESM in dist/, so no transpilePackages entry is needed.
};

export default nextConfig;
