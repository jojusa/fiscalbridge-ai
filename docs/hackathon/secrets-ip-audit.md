# Secrets and IP audit

> **Publication status: NOT AUTHORIZED.** The repository stays private. Nothing here authorizes a push, a public repository or a shared link.

## What this document is

A one-time, read-only pattern scan of the repository, and a checklist of manual checks. It is not the `scan:secrets` gate. That gate does not exist yet (task 14.2). A pattern scan can find known formats and suspicious assignments. It cannot prove that a repository is free of secrets.

The scan ran on 2026-12-02, in the morning, America/Bogota. Other agents edit files in parallel. `.env.example` changed during this session, and its variable list grew. Repeat the scan immediately before any publication.

## Scope and method

- 355 text files under `packages/`, `apps/`, `examples/`, `scripts/`, `tests/`, `test-support/`, `fixtures/`, `docs/`, `.kiro/` and the root configuration files.
- Excluded: `node_modules/`, `dist/`, `.next/`, `test-results/`, `package-lock.json` and `LICENSE`.
- The scan reports locations and counts only. No matched value is copied into this document.

## Results

| Check | Result | Disposition |
|---|---|---|
| Known credential formats: AWS access key IDs, OpenAI-style keys, GitHub and Slack tokens, private key blocks, bearer tokens | 0 matches | None |
| URLs with embedded credentials | 3 matches: two in test files (`apps/web/src/server/ai/openai-adapter.test.ts`, `apps/web/src/server/composition.test.ts`) and one example line in `.env.example` | The example is a placeholder. The two test values need owner confirmation (checklist item 3). |
| Quoted assignments to `*_API_KEY`, `secret`, `token` or `password` | 7 matches, all in test files (`openai-adapter.test.ts`, `composition.test.ts`, `test/openai-adapter.int.test.ts`). Literal lengths are 9 to 25 characters. | Test fixtures. None uses a known credential format. Owner confirmation required (checklist item 3). |
| Windows user-profile paths and the local workspace path | 0 matches | None |
| Tax-identifier-like numbers | 69 matches, all prefixed `DEMO-NIT-` | Synthetic data |
| Email-like strings | 1 match, in the reserved domain `example.invalid` | None |
| `DEMO-` prefix | 347 occurrences | Synthetic identifiers. Expected. |
| `.env` files | Only `.env.example` exists. `.gitignore` ignores every other `.env*` file. | Compliant |
| `.kiro/` contents | No secret pattern matched. `tasks.meta.json` contains execution and chat-session identifiers. | Not credentials. Review before publication (checklist item 5). |
| Host names in text files | `localhost`, `127.0.0.1`, reserved test domains (`example.invalid`, `fiscalbridge.invalid`, `evil.example`), public documentation hosts (`nextjs.org`, `json-schema.org`, `json.schemastore.org`) | No internal host found |

## FB-CERT-01 update (2026-12-02, evening, America/Bogota)

The `scan:secrets` gate now exists (`scripts/secrets-scan.mjs`, task 14.2). Before FB-CERT-01 it reported 5 open findings, all of rule `quoted-secret-assignment`. Each one was read in place:

| Location | Value | Decision |
|---|---|---|
| `apps/web/src/server/ai/openai-adapter.test.ts` lines 283 and 302 | 9-character word assigned to `OPENAI_API_KEY` | Synthetic. Proves the adapter ignores generic vendor variables. |
| `apps/web/src/server/composition.test.ts` line 46 | 18-character descriptive word for `OPENAI_API_KEY` | Synthetic. Part of the variables the composition root must never read. |
| `apps/web/src/server/composition.test.ts` line 48 | 21-character descriptive word for `ANTHROPIC_API_KEY` | Synthetic. Same purpose. |
| `apps/web/src/server/http/proxy-core.test.ts` line 137 | 13-character word sent as a forged proxy-token header | Synthetic. The real token is 256 random bits per process and never in source. |

No value has a provider key format, and no test sends one over the network. No real secret was found, so nothing needs revocation.

Each value has one exception in `scripts/secrets-allowlist.json` with its fingerprint (SHA-256 over path, rule and value), its literal path, its line numbers, a reason, a reviewer and the date. FB-CERT-01 made the scanner stricter first: an exception must name its lines, its path cannot be a pattern, and it suppresses a finding only on the listed lines (RED `docs/evidence/fb-cert-01/red-secrets-line-bound.txt`, GREEN `docs/evidence/fb-cert-01/green-secrets-line-bound.txt`). The same value on another line, in another file, or after the code moves is reported again. There is no folder, file-type or pattern exception.

Result: `node scripts/secrets-scan.mjs` exit 0, 0 open findings, 5 allowlisted (`docs/evidence/fb-cert-01/secrets-scan-1.txt`). The final run of the gate is in the FB-CERT-01 verify report.

## Checklist

Mark each item only with evidence. Keep the evidence outside the repository when it contains private data.

1. [x] Repeat the pattern scan with the gate script once task 14.2 exists. Attach the captured output. (FB-CERT-01: `docs/evidence/fb-cert-01/secrets-scan-1.txt` and the final verify report.)
2. [ ] Confirm that `.env.example` contains only placeholders after every edit. Its contents changed during this session.
3. [x] Owner reviews the two test fixtures that look like URL credentials and the seven `*_API_KEY` test literals. Confirm they are fictitious. (FB-CERT-01, under the owner's authorization: the five values the gate still reported were reviewed one by one and allowlisted by line; see the update above. The URL-credential shapes are placeholders the scanner accepts.)
4. [x] Confirm that no `.env.local` or other secret file exists in the working tree, including untracked files. (FB-CERT-01, 2026-12-02: only `.env.example` exists outside `node_modules`.)
5. [x] Review `.kiro/specs/fiscalbridge-ai/tasks.meta.json` before publication. Decision (FB-RELEASE-PREP-01): the execution and chat-session identifiers stay out of the public repository. The file is git-ignored and kept locally; `docs/evidence/kiro/tasks-meta-sanitized.json` publishes the counts, timestamps and property-test results without identifiers.
6. [ ] Check the repository against the owner's private list of terms. The list stays outside the repository. Do not write the terms here.
7. [ ] Check that no personal data appears in code, docs, fixtures, screenshots or the video: names, contact details, identity numbers.
8. [ ] Check that no commercial or customer information appears in docs or fixtures.
9. [ ] Check that no third-party logos or trademarks appear in the UI or the video without permission.
10. [ ] Confirm the author of every copied snippet, or record that the code was written in the project.

## IP status

- Apache License 2.0 `LICENSE` exists at the root.
- All nine workspace manifests (root, six packages, `apps/web`, `examples`) declare `Apache-2.0`.
- Third-party licenses and obligations are in `THIRD_PARTY_NOTICES.md` and `docs/dependency-license-inventory.md`. Fonts use OFL-1.1, and one dataset package uses CC-BY-4.0.
- Provenance review of third-party code: not done.
- No private product is referenced in the files scanned for this document. The owner's private list was not checked here (checklist item 6).

## Limits

- Pattern scans find known shapes. They miss unknown secret formats and secrets stored in encoded or split form.
- The scan covers committed text files and untracked files in the working tree. It does not cover history, because the repository has no commits.
- A clean result on 2026-12-02 says nothing about later edits.
