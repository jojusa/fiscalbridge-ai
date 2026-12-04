/**
 * Test stand-in for the `server-only` marker package.
 *
 * `server-only` resolves to a module that throws unless the bundler selects the
 * `react-server` export condition, which Next.js does for server code. Vitest
 * runs apps/web server modules in plain Node.js without that condition, so
 * `vitest.config.ts` aliases `server-only` to this empty module. Only test runs
 * use the alias; `next build` keeps the real package and its client-bundle guard.
 */
export {};
