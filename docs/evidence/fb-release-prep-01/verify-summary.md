# FB-RELEASE-PREP-01 verification gate, run 20261203T192232Z

Sanitized copy of the summary written by `npm run verify` (`scripts/verify.mjs`). Paths, user and host names are not included.

- Status: **PASS**
- Started: 2026-12-03T19:22:33.215Z
- Finished: 2026-12-03T19:27:19.767Z
- Node.js: v24.22.1 on win32 x64
- package-lock.json SHA-256: 885c4f7c22dae7042d691625c6aff755e782e5ff859a38e1abe0e03ec2db95a9
- Gates: 17, passed: 17

| Gate | Title | Status | Seconds |
|---|---|---|---|
| dep-rules | dependency rules (dependency-cruiser and forbidden-API scan) | PASS | 8.3 |
| typecheck | typecheck (tsc -b) | PASS | 7.9 |
| lint | lint (ESLint) | PASS | 39.2 |
| build | build | PASS | 16.6 |
| unit | unit tests | PASS | 6.8 |
| tooling | tooling tests (scripts/) | PASS | 2.3 |
| prop | property tests | PASS | 3.2 |
| int | integration tests (including concurrency) | PASS | 3.7 |
| portability | portability test | PASS | 7.5 |
| security | security tests | PASS | 2.1 |
| e2e | Playwright E2E tests | PASS | 112.6 |
| bench | performance benchmark | PASS | 68.7 |
| audit | npm audit (high and critical) | PASS | 1.5 |
| secrets | secrets scan (including .kiro and reports) | PASS | 1.0 |
| license | license check against the allowlist | PASS | 0.8 |
| inventory | dependency and license inventory | PASS | 0.7 |
| examples | examples (core financial packages) | PASS | 3.4 |
