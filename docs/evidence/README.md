# Public evidence

> Demo with synthetic data. Not production financial software.

Captured output of the checks that the README and the hackathon documents cite. Every file here is a sanitized copy of a report that the maintainer produced by running a command on a local machine. The command, the date and the result are in the document that cites the file.

## What sanitizing changed

`node scripts/publication.mjs evidence` writes these copies and fails if a private value is still in one of them. It replaces:

| Original | Copy |
|---|---|
| Absolute workspace path | `<repo>` |
| Home directory of the user | `<home>` |
| Any other drive path (for example a tool install folder) | `<path>` |
| Operating-system user name and host name | `<user>`, `<host>` |
| Kiro chat-session identifiers | `<session-id>` |
| Terminal color codes, CRLF line endings | removed, LF |

Nothing else is edited. Test counts, durations, hashes and pass or fail lines are as the command printed them.

## What is not published

- The original reports stay on the maintainer's machine in `reports/`, which is git-ignored. References to `reports/...` in older documents, for example in the task list under `.kiro/specs`, point to those local originals.
- `.kiro/specs/fiscalbridge-ai/tasks.meta.json` is not committed: it is excluded locally in `.git/info/exclude`, not in `.gitignore`, so that `.kiro` is never listed in `.gitignore`. It holds Kiro execution and chat-session identifiers, and `npm run publish:check` fails if it ever enters the published set. [`kiro/tasks-meta-sanitized.json`](kiro/tasks-meta-sanitized.json) keeps the property-test results and, per task, the number of recorded executions with the first and last timestamp.
- Specs, steering and hooks under `.kiro` are published.

## Index

| Folder or file | Content |
|---|---|
| [`fb-cert-01/verify-summary.md`](fb-cert-01/verify-summary.md) | The 17 gates of `npm run verify`, run `20261203T052150Z` |
| `fb-cert-01/red-*.txt`, `green-*.txt` | Failing run before and passing run after each FB-CERT-01 fix |
| `fb-cert-01/image-inventory-2.txt`, `docker-smoke-2.txt` | Packages inside the Docker image and the HTTP smoke test of the container |
| `fb-cert-01/linux-license-eval-*.txt`, `post-verify-license.txt`, `post-verify-secrets.txt`, `secrets-scan-1.txt` | License evaluation for the Linux target and the secrets scan |
| `fb-cert-01/bench-after-opt.txt`, `engine-before.txt`, `engine-after.txt`, `verify-bench.txt` | Benchmark and engine output hashes before and after the engine change |
| `fb-release-prep-01/` | FB-RELEASE-PREP-01: audit retention, IPv6 client key, deployment checks, image inventory without sharp and libvips, container checks, the summary and log of every gate of the closing `npm run verify` run |
| `fb-final-01/` | FB-FINAL-01: audit limits of live sessions (failing and passing runs), image inventory and container check of the final image, publication check, and the summary and log of every gate of the closing `npm run verify` run |
| [`kiro/tasks-meta-sanitized.json`](kiro/tasks-meta-sanitized.json) | Kiro task execution counts and property-test results |
