---
inclusion: always
---

# Product: FiscalBridge AI

## Problem

Accountants reconcile a bank statement against the company ledger by hand. FiscalBridge AI imports a bank CSV and a ledger CSV with explicit import profiles, runs configurable deterministic matching rules (R1_EXACT → R2_REFERENCE → R3_AMOUNT_DATE → R4_AMOUNT_DIFFERENCE), surfaces anomalies with evidence, lets a human approve, reject or reverse matches, and exports the result.

Core principle: **the deterministic engine decides; the AI layer only explains.** Explanations are read-only annotations validated against the Reconciliation_Result.

Built for the Kiroween 2026 hackathon (Frankenstein category). Deadline 2026-12-04 17:00 America/Bogota, internal target 12:00.

## Positioning

- Demo application with **synthetic data only**. Never presented as production financial software.
- Required notice on the landing screen and every footer: "Demo with synthetic data. Not production financial software."
- P0 persistence is in memory, single Node.js process, lost on restart, not durable enterprise storage.
- Domain packages are framework-free so a separate commercial product can adopt them later, one-way. Never import from, reference, or name any private product.

## Scope

**P0 (hackathon submission, required):**
- Monorepo with six domain packages plus `apps/web` and `examples/`.
- Versioned contracts, exact bigint Money, CSV import with profiles and row errors.
- Deterministic engine R1–R4 with Evidence, anomalies, candidate caps, safe auto-reconciliation.
- Match state machine with approve, reject, reverse, supersede/restore, optimistic versioning, idempotency.
- Anomaly explanations: `deterministic` (default), `simulated` (mock provider, labelled "Simulated AI"), `real` (disabled until owner authorizes provider, model, key and budget).
- Next.js web app: landing, instant demo, imports, configuration, dashboard, reconciled, pending, anomalies, match detail, review, export.
- Session isolation and retention, audit log, HTTP API with OpenAPI 3.1, security headers.
- Synthetic Demo_Generator with Expected_Results_Manifest, reproducible benchmark, `npm run verify` gate.
- Hackathon docs: README, Kiro evidence, ERP integration blueprint, Devpost text, video script, secrets and IP audit.

**P1 (only after every P0 gate passes; must keep all P0 tests green):**
- PostgreSQL 18 adapter (`fiscalbridge-postgres`, port 55432) behind the existing ports.
- Group matching (1-to-2..5) and manual pairing.
- During P0, create only the interfaces P1 strictly needs.

## Out of scope (MVP)

E-invoicing; DIAN, APIDIAN, SIIGO or any ERP integration; integration with any private product; real bank connections; automatic bookkeeping or accounting entries; currency conversion; user accounts, subscriptions, billing; distributed infrastructure; real LLM calls until the owner authorizes provider, model, key and budget.

## Licensing and publication

- Apache License 2.0 for all new FiscalBridge AI code; `Apache-2.0` in every `package.json`.
- Publishing the repository is **not authorized**. Keep it private; the audit checklist records publication as not authorized.
