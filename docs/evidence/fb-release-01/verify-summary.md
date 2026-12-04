# FB-RELEASE-01 verification gate, run 20261204T194136Z

Sanitized copy of the summary written by `npm run verify` (`scripts/verify.mjs`). Paths, user and host names are not included.

- Status: **PASS**
- Started: 2026-12-04T19:41:36.928Z
- Finished: 2026-12-04T19:47:39.187Z
- Node.js: v24.22.1 on win32 x64
- package-lock.json SHA-256: 885c4f7c22dae7042d691625c6aff755e782e5ff859a38e1abe0e03ec2db95a9
- Gates: 17, passed: 17

| Gate | Title | Status | Seconds |
|---|---|---|---|
| dep-rules | dependency rules (dependency-cruiser and forbidden-API scan) | PASS | 11.8 |
| typecheck | typecheck (tsc -b) | PASS | 8.9 |
| lint | lint (ESLint) | PASS | 54.0 |
| build | build | PASS | 19.5 |
| unit | unit tests | PASS | 12.5 |
| tooling | tooling tests (scripts/) | PASS | 2.8 |
| prop | property tests | PASS | 4.5 |
| int | integration tests (including concurrency) | PASS | 5.5 |
| portability | portability test | PASS | 8.9 |
| security | security tests | PASS | 2.9 |
| e2e | Playwright E2E tests | PASS | 138.7 |
| bench | performance benchmark | PASS | 79.4 |
| audit | npm audit (high and critical) | PASS | 2.9 |
| secrets | secrets scan (including .kiro and reports) | PASS | 2.9 |
| license | license check against the allowlist | PASS | 1.0 |
| inventory | dependency and license inventory | PASS | 0.9 |
| examples | examples (core financial packages) | PASS | 5.0 |
