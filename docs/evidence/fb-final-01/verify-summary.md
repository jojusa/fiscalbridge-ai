# FB-FINAL-01 verification gate, run 20261203T212551Z

Sanitized copy of the summary written by `npm run verify` (`scripts/verify.mjs`). Paths, user and host names are not included.

- Status: **PASS**
- Started: 2026-12-03T21:25:51.616Z
- Finished: 2026-12-03T21:31:24.484Z
- Node.js: v24.22.1 on win32 x64
- package-lock.json SHA-256: 885c4f7c22dae7042d691625c6aff755e782e5ff859a38e1abe0e03ec2db95a9
- Gates: 17, passed: 17

| Gate | Title | Status | Seconds |
|---|---|---|---|
| dep-rules | dependency rules (dependency-cruiser and forbidden-API scan) | PASS | 8.6 |
| typecheck | typecheck (tsc -b) | PASS | 8.9 |
| lint | lint (ESLint) | PASS | 45.1 |
| build | build | PASS | 18.8 |
| unit | unit tests | PASS | 8.8 |
| tooling | tooling tests (scripts/) | PASS | 2.7 |
| prop | property tests | PASS | 3.5 |
| int | integration tests (including concurrency) | PASS | 3.8 |
| portability | portability test | PASS | 8.7 |
| security | security tests | PASS | 2.5 |
| e2e | Playwright E2E tests | PASS | 131.3 |
| bench | performance benchmark | PASS | 80.9 |
| audit | npm audit (high and critical) | PASS | 1.9 |
| secrets | secrets scan (including .kiro and reports) | PASS | 1.6 |
| license | license check against the allowlist | PASS | 1.3 |
| inventory | dependency and license inventory | PASS | 0.9 |
| examples | examples (core financial packages) | PASS | 3.7 |
