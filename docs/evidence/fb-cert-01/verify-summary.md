# FB-CERT-01 verification gate, run 20261203T052150Z

Sanitized copy of the summary written by `npm run verify` (`scripts/verify.mjs`). Paths, user and host names are not included.

- Status: **PASS**
- Started: 2026-12-03T05:21:50.785Z
- Finished: 2026-12-03T05:30:12.219Z
- Node.js: v24.22.1 on win32 x64
- package-lock.json SHA-256: 885c4f7c22dae7042d691625c6aff755e782e5ff859a38e1abe0e03ec2db95a9
- Gates: 17, passed: 17

| Gate | Title | Status | Seconds |
|---|---|---|---|
| dep-rules | dependency rules (dependency-cruiser and forbidden-API scan) | PASS | 20.5 |
| typecheck | typecheck (tsc -b) | PASS | 15.9 |
| lint | lint (ESLint) | PASS | 67.4 |
| build | build | PASS | 35.3 |
| unit | unit tests | PASS | 11.5 |
| tooling | tooling tests (scripts/) | PASS | 3.2 |
| prop | property tests | PASS | 4.7 |
| int | integration tests (including concurrency) | PASS | 5.3 |
| portability | portability test | PASS | 13.6 |
| security | security tests | PASS | 4.0 |
| e2e | Playwright E2E tests | PASS | 184.6 |
| bench | performance benchmark | PASS | 121.7 |
| audit | npm audit (high and critical) | PASS | 2.5 |
| secrets | secrets scan (including .kiro and reports) | PASS | 2.6 |
| license | license check against the allowlist | PASS | 1.4 |
| inventory | dependency and license inventory | PASS | 1.5 |
| examples | examples (core financial packages) | PASS | 5.6 |
