# Requirements Document

## Introduction

FiscalBridge AI is a bank reconciliation web application for the Kiroween 2026 hackathon (Frankenstein category). A deterministic reconciliation engine decides; a generative AI layer only explains. Users import a bank statement CSV and a ledger CSV with explicit import profiles, run configurable deterministic matching rules, inspect anomalies with AI or deterministic explanations, approve, reject or reverse matches, and export the result.

A second goal is reuse: the financial domain packages (contracts, reconciliation core, importers, anomaly analysis, application use cases) stay independent of Next.js, React, any database or ORM, any LLM provider and any FiscalBridge AI user interface, so they can later be adopted one-way by a separate commercial product. All data is synthetic. The application is a demo and is not presented as production-ready financial software. P0 persistence is in memory, within one process, and is not durable enterprise storage.

**Priorities**

- **P0**: required for the hackathon submission (deadline 2026-12-04 17:00 America/Bogota, internal target 12:00).
- **P1**: started only after every P0 verification gate passes; P1 work must leave every P0 test passing. Only the interfaces strictly needed by P1 are created during P0.

**Technical constraints (owner-mandated)**: Node.js 24, TypeScript strict mode, npm workspaces with a committed lockfile, Next.js 16, React 19, Tailwind CSS, Zod, Vitest, fast-check, Playwright, Docker Compose, OpenAPI 3.1 for public HTTP contracts, PostgreSQL 18 (P1). Kubernetes, microservices and Redis are excluded.

**Licensing and publication**: the owner has authorized Apache License 2.0 for the new, independent FiscalBridge AI code. Publishing the repository is not yet authorized.

**Out of scope (MVP)**: e-invoicing; DIAN, APIDIAN, SIIGO or any other ERP integration; integration with any private product; real bank connections; automatic bookkeeping or creation of accounting entries; currency conversion; user accounts, subscriptions and billing; distributed infrastructure; real LLM calls until the owner authorizes provider, model, key and budget.

**Autonomous decisions** (taken under the owner's delegated autonomy, guided by financial exactness, secure defaults, transactional integrity, determinism, traceability, reuse, duplicate prevention and evidence-based certification):

- Per-currency Amount_Difference_Limit and Fee_Max_Amount values (Requirement 6, criterion 12) are configurable demo defaults. A currency without a configured value uses 0, which yields no R4_AMOUNT_DIFFERENCE proposals and no Possible_Bank_Fee classification for that currency.
- Rows whose normalized amount is zero are rejected with Row_Error AMOUNT_ZERO.
- AI_Mode defaults to `deterministic`. `simulated` is selected only explicitly through configuration and always carries a visible "Simulated AI" label. `real` stays disabled until the owner authorizes provider, model, API key and budget and every Global_AI_Limits value is configured.
- Capacity_Limits defaults are 100 active Demo_Sessions and 500,000 stored movements, both configurable.
- Publication of the repository is not authorized. Apache License 2.0 is approved for the new FiscalBridge AI code.
- The Currency_Table is fixed per Web_App process, so imported Money and Rule_Config limits always share one Scale per currency.
- The Default_Bank_Profile uses Signed_Column and the Default_Ledger_Profile uses Debit_Credit_Columns, which gives the demo files different Amount_Layouts (Requirement 12, criterion 7).
- When a row fails several validations, Row_Errors follow a fixed precedence (Requirement 5, criterion 21) so that the Expected_Results_Manifest is deterministic.

## Glossary

- **FiscalBridge_AI**: The complete system: all workspace packages plus the web application.
- **Contracts_Package**: The `financial-contracts` package. Versioned TypeScript types and runtime validators for all domain data, including Money operations.
- **Reconciliation_Engine**: The `reconciliation-core` package. A pure deterministic function from Bank_Movements, Ledger_Movements and a Rule_Config to a Reconciliation_Result.
- **Application_Layer**: The `reconciliation-application` package. Use cases (import movements, create run, execute rules, query results, review anomalies, approve, reject or reverse matches, export) that reach infrastructure only through Ports.
- **Port**: A TypeScript interface owned by the Application_Layer or Anomaly_Analyzer, typed only with Contracts_Package types, and implemented by an adapter.
- **Clock_Port**: The Port that supplies the current UTC timestamp to the Application_Layer.
- **ID_Generator_Port**: The Port that supplies random identifiers (session IDs, record IDs) to the Application_Layer.
- **Importer**: The `reconciliation-importers` package. CSV parsing, Import_Profile handling, validation, normalization and CSV export.
- **Anomaly_Analyzer**: The `anomaly-analysis` package. Deterministic explanations, the Explanation contract, the LLM_Provider Port, the Explanation validator and the AI_Explainer.
- **AI_Explainer**: The Anomaly_Analyzer component that requests a generative Explanation through the LLM_Provider and validates the response against the Reconciliation_Result.
- **LLM_Provider**: The Port for a generative model. Implementations: Mock_LLM_Provider and OpenAI_Compatible_Adapter.
- **Mock_LLM_Provider**: A deterministic LLM_Provider without network access, used only in automated tests and in AI_Mode `simulated`.
- **OpenAI_Compatible_Adapter**: The real LLM_Provider adapter for an OpenAI-compatible chat completions HTTP API, located in server-only code of the Web_App.
- **AI_Mode**: The explanation mode selected by the Web_App composition root: `deterministic` (default), `simulated` (Mock_LLM_Provider, labelled as simulated) or `real` (OpenAI_Compatible_Adapter).
- **Global_AI_Limits**: Process-wide limits for real LLM calls: maximum calls per minute, maximum concurrent calls, maximum calls per UTC day and maximum tokens per UTC day.
- **Persistence_Port**: The repository Ports of the Application_Layer. Implementations: In_Memory_Adapter (P0) and PostgreSQL_Adapter (P1), both in the `reconciliation-persistence` package.
- **In_Memory_Adapter**: The P0 Persistence_Port implementation that keeps all data in the memory of one Node.js process.
- **PostgreSQL_Adapter**: The P1 Persistence_Port implementation backed by PostgreSQL 18.
- **Web_App**: The `apps/web` Next.js application: user interface, HTTP_API and composition root that wires adapters to Ports.
- **HTTP_API**: The HTTP route handlers exposed by the Web_App.
- **Demo_Generator**: The seeded script that produces the synthetic CSV files and the Expected_Results_Manifest.
- **Benchmark_Runner**: The seeded script that measures Reconciliation_Engine performance (Requirement 22).
- **Verification_Suite**: The set of npm scripts that implement the verification gates.
- **Money**: A value made of an arbitrary-precision integer amount in Minor_Units (`bigint`), a Currency_Code and a Scale.
- **Minor_Units**: The integer count of the smallest currency unit at the given Scale (1234567 at Scale 2 represents 12345.67).
- **Scale**: The number of fractional decimal digits of a currency, an integer from 0 to 4, taken from the Currency_Table.
- **Currency_Code**: An ISO 4217 three-letter alphabetic code.
- **Currency_Table**: Configuration mapping each supported Currency_Code to a Scale. Defaults: COP 2, USD 2, EUR 2, JPY 0, KWD 3. Configurable at Web_App startup and identical for every import and Reconciliation_Run of one process.
- **Amount_Text_Limits**: Safe limits for an amount cell: at most 40 characters after trimming, at most 15 significant integer digits, leading zeros excluded (absolute value at most 999,999,999,999,999 major units plus fraction), and at most Scale fractional digits. Absolute Minor_Units are therefore below 10^(15+Scale), at most 10^19.
- **Original_Amount_Text**: The raw text of the amount cell used for a movement (the single amount cell, the filled debit or credit cell, or the absolute amount cell), exactly as read.
- **Signed_Amount**: The normalized Money of a movement from the perspective of the reconciled bank account: positive means inflow, negative means outflow.
- **Direction**: Inflow when Signed_Amount is positive, Outflow when Signed_Amount is negative, always from the reconciled bank account perspective.
- **Account_Scope_ID**: The identifier of the reconciled bank account (for example `DEMO-ACC-001`) assigned to every movement of an import.
- **Run_Scope**: The set of movements from the bank Import_Result and the ledger Import_Result of one Reconciliation_Run.
- **Bank_Movement**: A normalized bank statement row: Movement_ID, optional External_ID, Account_Scope_ID, date, Signed_Amount, Direction, Original_Amount_Text, Original_Reference, Normalized_Reference, description, Original_Values and source row number.
- **Ledger_Movement**: A normalized ledger row for the reconciled bank account with the same fields as a Bank_Movement.
- **Movement_ID**: An identifier derived from the source kind (BANK or LEDGER), the SHA-256 hash of the file content and the row number, so the same file always yields the same IDs.
- **External_ID**: An optional identifier supplied in the CSV and preserved unchanged.
- **Original_Values**: The raw cell strings of a row exactly as read, keyed by header name.
- **Original_Reference**: The reference cell text exactly as read.
- **Normalized_Reference**: A reference after Unicode NFKD decomposition, removal of combining marks, conversion to uppercase and removal of every character outside A–Z and 0–9.
- **Reference_Match_Kind**: Exact when two Original_References are identical after trimming; Normalized when only the Normalized_References are equal.
- **Format_Profile**: Text parsing settings: delimiter, decimal separator, thousands separator and date format.
- **Amount_Layout**: One of Signed_Column (one signed amount column), Debit_Credit_Columns (separate debit and credit columns) or Absolute_With_Type (one non-negative amount column plus a movement type column).
- **Sign_Convention**: The rule that converts amount cells into Signed_Amount: for Signed_Column an Invert_Sign flag; for Debit_Credit_Columns which column (debit or credit) is the Inflow column; for Absolute_With_Type the lists Inflow_Type_Values and Outflow_Type_Values.
- **Import_Profile**: A named, versioned set for one source (bank or ledger): Format_Profile, Amount_Layout, Sign_Convention, Column_Mapping, default Currency_Code and default Account_Scope_ID.
- **Default_Format_Profile**: Comma delimiter, `.` decimal separator, no thousands separator, `YYYY-MM-DD` date format.
- **Default_Bank_Profile**: The Import_Profile proposed for bank files: Default_Format_Profile, Amount_Layout Signed_Column with Invert_Sign false; when the user selects Debit_Credit_Columns, credit is the Inflow column.
- **Default_Ledger_Profile**: The Import_Profile proposed for ledger files: Default_Format_Profile, Amount_Layout Debit_Credit_Columns with debit as the Inflow column; when the user selects Signed_Column, Invert_Sign false. Both default profiles start with empty Inflow_Type_Values and Outflow_Type_Values, which the user fills when selecting Absolute_With_Type.
- **Column_Mapping**: The assignment of CSV headers to canonical fields: date, amount, debit, credit, movement_type, currency, reference, description, external_id.
- **Import_Result**: The outcome of one import: Import_Profile used, Account_Scope_ID, accepted movements, Row_Errors, warnings, row counts and file content hash.
- **Row_Error**: A record of a rejected row: row number, column, error code, message and original value.
- **Rule_Config**: Versioned reconciliation policy: enabled rules, Date_Tolerance_Days, Amount_Difference_Limit and optional Amount_Difference_Limit_Bps per currency, R3 auto-accept flag, Max_Candidates_Per_Movement, Fee_Keywords, Fee_Max_Amount per currency, and the group matching flag (P1, default false).
- **Date_Tolerance_Days**: Maximum absolute calendar-day distance for date proximity rules. Integer 0–31, default 3.
- **Amount_Difference_Limit**: Maximum absolute non-zero Amount_Difference, in Minor_Units of one currency, for which rule R4_AMOUNT_DIFFERENCE proposes a Match for review. A detection and proposal tolerance only; it never authorizes automatic reconciliation. A currency without a configured value uses 0, so that currency has no R4 proposals.
- **Amount_Difference_Limit_Bps**: An optional per-currency limit in basis points (0–10,000), satisfied when |Amount_Difference| × 10,000 ≤ bps × max(|bank Signed_Amount|, |ledger Signed_Amount|), computed with integer arithmetic.
- **Max_Candidates_Per_Movement**: The maximum number of candidates recorded per movement under one rule. Integer 2–100, default 20.
- **Fee_Keywords**: Normalized description keywords that identify a possible bank fee. Defaults in Requirement 6.
- **Fee_Max_Amount**: Maximum absolute amount, in Minor_Units per currency, of a movement classified as Possible_Bank_Fee. A currency without a configured value uses 0, so that currency has no Possible_Bank_Fee classification.
- **Session_TTL**: Inactivity period after which a Demo_Session and all of its data are deleted. Web_App default 30 minutes, configurable from 5 to 1440 minutes (`FISCALBRIDGE_SESSION_TTL_MINUTES`). The Application_Layer default, used when no TTL is passed, is 24 hours.
- **Activity_Protection_Window**: Minimum inactivity before a Demo_Session may be reclaimed to free a Max_Active_Sessions slot. Default 10 minutes, configurable from 1 minute to the Session_TTL (`FISCALBRIDGE_SESSION_ACTIVE_GRACE_MINUTES`).
- **Capacity_Limits**: Process-wide limits of the In_Memory_Adapter: Max_Active_Sessions (default 100) and Max_Stored_Movements across all sessions (default 500,000), both configurable.
- **Reconciliation_Run**: One execution: run ID, Account_Scope_ID, immutable copies of the two Import_Results, Rule_Config, engine version, creation timestamp, Run_Version and Reconciliation_Result.
- **Run_Version**: A non-negative integer of a Reconciliation_Run, incremented by 1 on every successful state change, used for expected-version checks.
- **Reconciliation_Result**: The Engine output: Matches, Anomalies, a Movement_Status per input movement and summary totals.
- **Match**: A link between exactly one Bank_Movement and exactly one Ledger_Movement with Match ID, rule ID, Evidence, Confidence_Level and Match_Status.
- **Movement_Group**: A set of movements on one side linked to one movement on the other side (P1).
- **Evidence**: A structured record: rule ID and version, involved Movement_IDs, compared field values (including Original_Reference, Normalized_Reference and Reference_Match_Kind), Amount_Difference, Date_Difference_Days and Confidence_Level.
- **Amount_Difference**: Bank Signed_Amount minus Ledger Signed_Amount, as Money.
- **Date_Difference_Days**: Bank movement date minus Ledger movement date, in calendar days.
- **Confidence_Level**: One of High, Medium or Low, fixed per rule in Requirement 6.
- **Match_Status**: One of Auto_Reconciled, Pending_Review, Manually_Reconciled, Rejected, Superseded, Reversed.
- **Movement_Status**: One of Auto_Reconciled, Manually_Reconciled, Pending_Review, Unmatched, derived from Matches.
- **Row_Status**: One of Valid or Validation_Error, assigned to each CSV row during import.
- **Anomaly**: A record with Anomaly ID, Anomaly_Type, involved Movement_IDs and Evidence.
- **Anomaly_Type**: One of Amount_Difference, Ambiguous_Match, Potential_Duplicate, Reference_Collision, Currency_Mismatch, Possible_Bank_Fee, Unmatched_Bank_Movement, Unmatched_Ledger_Movement.
- **Manual_Decision**: A user decision of kind approve, reject or reverse on one Match (P0), or of kind pair on two movements (P1, Requirement 21), with reason, actor (Demo_Session ID hash), Clock_Port timestamp, expected Run_Version and Idempotency_Key.
- **Reversal**: A Manual_Decision of kind reverse that undoes an Auto_Reconciled or Manually_Reconciled Match.
- **Idempotency_Key**: A client-supplied UUID that identifies one logical write operation.
- **Explanation**: A structured explanation of one Anomaly with an Explanation_Source and, when a generative response was discarded or not requested because of a limit, a Fallback_Reason_Code.
- **Explanation_Source**: One of AI (OpenAI_Compatible_Adapter), Simulated_AI (Mock_LLM_Provider) or Deterministic.
- **Fallback_Reason_Code**: One of SCHEMA_INVALID, CITATION_INVALID, REVIEW_ACTION_INVALID, EVIDENCE_MISMATCH, UNSUPPORTED_AMOUNT, PROVIDER_ERROR, PROVIDER_TIMEOUT, AI_QUOTA_EXCEEDED, AI_GLOBAL_LIMIT_REACHED.
- **Evidence_Hash**: The lowercase hex SHA-256 digest of the canonical JSON serialization (object keys sorted) of an Evidence record.
- **Review_Action**: One value from the fixed list: verify_amounts, check_missing_ledger_entry, check_missing_bank_movement, check_duplicate_posting, choose_correct_candidate, record_bank_fee_manually, confirm_currency, contact_bank.
- **Demo_Session**: An anonymous workspace identified by an unguessable session ID stored in a cookie; the isolation scope for all user data. The Demo_Session ID hash is the lowercase hex SHA-256 digest of the session ID.
- **Expected_Results_Manifest**: A JSON file listing, for the generated synthetic data, the expected Row_Errors, Matches, Movement_Status values and Anomaly_Types.
- **Audit_Log**: Append-only records of relevant operations.

## Requirements

### Requirement 1: Modular architecture and dependency rules [P0]

**User Story:** As the product owner, I want framework-independent domain packages with enforced boundaries, so that the reconciliation logic can be reused outside this web application.

#### Acceptance Criteria

1. THE FiscalBridge_AI SHALL be an npm workspaces monorepo containing the packages `financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis`, `reconciliation-application`, `reconciliation-persistence` and the application `apps/web`.
2. THE Verification_Suite SHALL fail when a workspace package imports another workspace package outside this allowed list: `financial-contracts` → none; `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis` → `financial-contracts`; `reconciliation-application` → `financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis`; `reconciliation-persistence` → `financial-contracts`, `reconciliation-application`; `apps/web` → any package.
3. THE Verification_Suite SHALL fail when a package other than `apps/web` depends on `next`, `react`, `react-dom` or a module of `apps/web`, when a package other than `reconciliation-persistence` depends on a database driver or ORM, or when a module other than the OpenAI_Compatible_Adapter depends on an LLM vendor SDK or an LLM endpoint URL.
4. THE Verification_Suite SHALL fail when a circular import exists between workspace packages or between modules within one package.
5. THE Web_App SHALL obtain every monetary total, Match, Movement_Status and Anomaly from Application_Layer use case outputs and SHALL perform no Money arithmetic or status derivation in React components.
6. THE Verification_Suite SHALL build `financial-contracts` and `reconciliation-core` independently, without building `apps/web`.
7. Each domain package SHALL expose its public API through a single documented package entry point declared in the `exports` field of its `package.json`.
8. THE Application_Layer and THE Anomaly_Analyzer SHALL declare every Port (persistence, Clock_Port, ID_Generator_Port, LLM_Provider) using only Contracts_Package types and TypeScript built-in types.

### Requirement 2: Engine purity and portability [P0]

**User Story:** As a developer integrating the engine elsewhere, I want proof that the core runs standalone, so that I can import the core without the web stack.

#### Acceptance Criteria

1. THE Verification_Suite SHALL fail when source code of `reconciliation-core` or `financial-contracts` references `fetch`, any `node:` built-in module, `process.env`, `Date.now`, a zero-argument `new Date()` or `Math.random`.
2. THE Verification_Suite SHALL run a portability test that executes a standalone Node.js 24 script importing the built `reconciliation-core` and `financial-contracts` with no Next.js, React, PostgreSQL driver, ORM or LLM SDK in the script's installed dependency tree, reconciles a fixed sample that includes an amount above 2^53 Minor_Units, and asserts the expected Reconciliation_Result.
3. THE FiscalBridge_AI SHALL include runnable usage examples for the public APIs of `reconciliation-core`, `reconciliation-importers`, `anomaly-analysis` and `reconciliation-application` (with the In_Memory_Adapter) in a top-level `examples` directory that may import any domain package but no module of `apps/web`, and THE Verification_Suite SHALL execute each example.

### Requirement 3: Versioned financial contracts [P0]

**User Story:** As a developer, I want typed, validated, versioned contracts, so that modules and future integrations exchange data safely.

#### Acceptance Criteria

1. THE Contracts_Package SHALL define a TypeScript type and a runtime validator for Money, Currency_Code, Movement_ID, Account_Scope_ID, Direction, Normalized_Reference, calendar date, Bank_Movement, Ledger_Movement, Format_Profile, Amount_Layout, Sign_Convention, Import_Profile, Column_Mapping, Import_Result, Row_Error, Rule_Config, Reconciliation_Run, Reconciliation_Result, Match, Evidence, Anomaly, Manual_Decision and Explanation.
2. THE Contracts_Package SHALL include a `contractVersion` field in every top-level contract (Import_Profile, Import_Result, Rule_Config, Reconciliation_Run, Reconciliation_Result, Manual_Decision, Explanation).
3. WHEN a validator receives input, THE Contracts_Package SHALL return either the typed value or a list of issues, each with a field path and an issue code.
4. IF an input declares an unsupported `contractVersion`, THEN THE Contracts_Package SHALL return an issue with code UNSUPPORTED_CONTRACT_VERSION.
5. THE Contracts_Package SHALL represent calendar dates as ISO 8601 `YYYY-MM-DD` strings without time of day and timestamps as ISO 8601 UTC strings.
6. WHEN data enters the system from an HTTP request, a CSV file, an LLM response or a database row, THE FiscalBridge_AI SHALL validate the data with the Contracts_Package validator in the receiving layer before further use.
7. FOR ALL valid contract values, serializing to JSON, parsing and validating SHALL produce a value deep-equal to the original (round-trip property).

### Requirement 4: Exact money handling [P0]

**User Story:** As an accountant, I want exact amounts without rounding or currency mixing, so that reconciliation results are financially trustworthy.

#### Acceptance Criteria

1. THE Contracts_Package SHALL represent every monetary amount as Money with Minor_Units held as an arbitrary-precision integer (`bigint`).
2. THE Contracts_Package SHALL serialize Minor_Units in JSON as a base-10 integer string and SHALL reject a JSON number in a Minor_Units field with issue code MINOR_UNITS_NOT_STRING.
3. THE Contracts_Package SHALL provide Money addition, subtraction, negation, absolute value and comparison that return exact results without rounding.
4. IF a Money operation receives operands with different Currency_Code or Scale, THEN THE Contracts_Package SHALL return a CURRENCY_MISMATCH error and no result value.
5. THE FiscalBridge_AI SHALL compare and aggregate amounts only within a single Currency_Code and SHALL use no exchange rates.
6. THE FiscalBridge_AI SHALL read each Scale from the Currency_Table.
7. FOR ALL Money values a, b and c of the same currency, (a + b) − b SHALL equal a, a + b SHALL equal b + a, and (a + b) + c SHALL equal a + (b + c) (arithmetic exactness property).
8. FOR ALL Money values, formatting to a decimal string at the value's Scale and parsing that string SHALL return an equal Money (round-trip property).
9. THE FiscalBridge_AI SHALL hold monetary amounts only as `bigint` Minor_Units or decimal strings during parsing, normalization, comparison, aggregation, serialization and display formatting, with no conversion to a JavaScript `number`.
10. THE Verification_Suite SHALL fail when source code of `financial-contracts`, `reconciliation-core`, `reconciliation-importers`, `reconciliation-application` or the amount formatting module of `apps/web` calls `parseFloat`, `Number.parseFloat` or `toFixed`.
11. THE FiscalBridge_AI SHALL keep, for every movement, the Original_Amount_Text, the normalized Signed_Amount, the Currency_Code and the Scale.
12. FOR ALL amounts within Amount_Text_Limits, including absolute Minor_Units above 2^53, importing, reconciling, aggregating, serializing and exporting SHALL preserve the exact value (no floating point property).

### Requirement 5: CSV import, import profiles and normalization [P0]

**User Story:** As a user, I want to upload bank and ledger CSVs with explicit, configurable formats and sign conventions and clear row errors, so that only valid, normalized data enters reconciliation.

#### Acceptance Criteria

1. WHEN a user uploads a bank or ledger CSV, THE Importer SHALL decode the file as UTF-8 (ignoring a leading byte order mark), parse the file with RFC 4180 quoting using the Format_Profile delimiter (comma, semicolon or tab), and treat the first non-empty row as the header row.
2. WHEN the header row is parsed, THE Importer SHALL propose the Default_Bank_Profile or Default_Ledger_Profile for the source and a Column_Mapping obtained by matching header names, case-insensitively, against a documented synonym list per canonical field, and THE Web_App SHALL let the user change the Column_Mapping, Format_Profile, Amount_Layout, Sign_Convention, default Currency_Code and Account_Scope_ID before import.
3. IF the Column_Mapping lacks date, lacks the columns required by the Amount_Layout (amount for Signed_Column; debit and credit for Debit_Credit_Columns; amount and movement_type for Absolute_With_Type), or lacks both reference and description, THEN THE Importer SHALL reject the import with error code MAPPING_INCOMPLETE.
4. THE Importer SHALL parse amounts using only the Format_Profile decimal separator (`.` or `,`) and thousands separator (none, `.`, `,` or space), and dates using only the Format_Profile date format (`YYYY-MM-DD`, `DD/MM/YYYY` or `MM/DD/YYYY`).
5. IF the Format_Profile decimal separator equals the thousands separator, THEN THE Importer SHALL reject the import with error code FORMAT_PROFILE_INVALID.
6. THE Importer SHALL derive Signed_Amount from the Import_Profile as follows: Signed_Column → the parsed value, negated when Invert_Sign is true; Debit_Credit_Columns → the value of the filled column, positive when that column is the Inflow column and negative otherwise; Absolute_With_Type → the parsed value, positive when the trimmed, case-folded type value is in Inflow_Type_Values and negative when the type value is in Outflow_Type_Values.
7. IF a row matches a condition in the following table, THEN THE Importer SHALL assign Row_Status Validation_Error, record a Row_Error with the listed code, exclude the row from accepted movements and continue with the next row:

   | Condition | Error code |
   |---|---|
   | Field count different from the header row | COLUMN_COUNT_MISMATCH |
   | Missing required value (date; amount cell for Signed_Column; amount or movement_type cell for Absolute_With_Type; reference and description both empty) | REQUIRED_VALUE_MISSING |
   | Unparseable or non-existent date | DATE_INVALID |
   | Amount text violating criterion 15 | AMOUNT_FORMAT_INVALID |
   | Amount text beyond Amount_Text_Limits (length or integer digits) | AMOUNT_OUT_OF_RANGE |
   | More fractional digits than the currency Scale | PRECISION_EXCEEDS_SCALE |
   | Normalized amount equal to zero | AMOUNT_ZERO |
   | Debit and credit both filled | DEBIT_CREDIT_BOTH_FILLED |
   | Debit and credit both unfilled | DEBIT_CREDIT_BOTH_EMPTY |
   | Negative value in a debit, credit or Absolute_With_Type amount column | NEGATIVE_IN_ABSOLUTE_COLUMN |
   | Type value in neither Inflow_Type_Values nor Outflow_Type_Values | UNKNOWN_MOVEMENT_TYPE |
   | Currency_Code absent from the Currency_Table | CURRENCY_UNSUPPORTED |
   | Non-empty External_ID shared with another row of the file (all sharing rows) | DUPLICATE_EXTERNAL_ID |

8. IF a file exceeds 2 MB, exceeds 5,000 data rows, is not valid UTF-8, contains no data rows, or contains a quoted field that is not closed before the end of the file, THEN THE Importer SHALL reject the whole file with error code FILE_TOO_LARGE, TOO_MANY_ROWS, INVALID_ENCODING, EMPTY_FILE or CSV_MALFORMED respectively and produce no movements.
9. THE Importer SHALL store every cell value in Original_Values as a literal string, including values beginning with `=`, `+`, `-` or `@`, without evaluating the value.
10. WHEN two or more accepted rows of one file share date, Signed_Amount, Currency_Code and Normalized_Reference (or description when the reference is empty), THE Importer SHALL add a DUPLICATE_ROW warning listing those row numbers.
11. WHEN the same file content is imported again within the same Demo_Session for the same source with the same Import_Profile and Account_Scope_ID, THE Application_Layer SHALL return the existing Import_Result without creating new movements.
12. WHEN an import completes, THE Importer SHALL return an Import_Result whose total row count equals accepted rows plus rejected rows.
13. FOR ALL accepted movements, normalizing an already normalized movement SHALL return an identical movement (idempotence property).
14. FOR ALL byte sequences up to 2 MB, THE Importer SHALL return either an Import_Result or a file-level error code without throwing an unhandled exception (robustness property).
15. THE Importer SHALL accept an amount text only when the text consists of an optional leading `-` (a `-` in a debit, credit or Absolute_With_Type amount column is then reported as NEGATIVE_IN_ABSOLUTE_COLUMN), integer digits either ungrouped or grouped by the configured thousands separator into a first group of 1–3 digits followed by groups of exactly 3 digits, and an optional configured decimal separator followed by at least one digit; any other character, including the non-configured separator, a currency symbol or an unconfigured space, SHALL make the amount text invalid.
16. THE Importer SHALL treat a debit or credit cell as filled when the cell is non-empty and the parsed value is non-zero.
17. IF an Import_Profile has empty Inflow_Type_Values or Outflow_Type_Values for Absolute_With_Type, or the two lists share a value after trimming and case-folding, THEN THE Importer SHALL reject the import with error code IMPORT_PROFILE_INVALID.
18. THE Importer SHALL assign Direction from the sign of Signed_Amount and the import's Account_Scope_ID to every accepted movement, and SHALL keep Original_Amount_Text, Original_Reference and Original_Values next to the normalized values.
19. THE Importer SHALL apply the bank and ledger Import_Profiles independently, so that the bank and ledger files of one Reconciliation_Run can use different Amount_Layouts and Sign_Conventions.
20. FOR ALL generated movement lists and each Amount_Layout and Sign_Convention (including Invert_Sign true), rendering the movements as CSV in that layout and importing the CSV with the same Import_Profile SHALL yield equal Signed_Amount and Direction (sign convention round-trip property).
21. WHEN a row meets more than one condition of criterion 7, THE Importer SHALL record only COLUMN_COUNT_MISMATCH for a row with a wrong field count, and otherwise one Row_Error per affected column using the first applicable condition in table order, so that identical input always yields identical Row_Errors.
22. IF the header row contains an empty header name or two header names that are equal after trimming and case-folding, THEN THE Importer SHALL reject the import with error code HEADER_INVALID.

### Requirement 6: Deterministic reconciliation rules [P0]

**User Story:** As an accountant, I want documented, configurable matching rules with evidence for every decision, so that I can trust and audit automatic reconciliation.

#### Acceptance Criteria

1. THE Reconciliation_Engine SHALL evaluate these one-to-one rules, in priority order R1 → R4, considering only pairs within the Run_Scope with equal Currency_Code and equal Account_Scope_ID:

   | Rule | Conditions | Confidence_Level | Match_Status when unique |
   |---|---|---|---|
   | R1_EXACT | equal Signed_Amount, equal date, equal non-empty Normalized_Reference | High | Auto_Reconciled |
   | R2_REFERENCE | equal Signed_Amount, equal non-empty Normalized_Reference, absolute Date_Difference_Days ≤ Date_Tolerance_Days | Medium | Auto_Reconciled |
   | R3_AMOUNT_DATE | equal Signed_Amount, absolute Date_Difference_Days ≤ Date_Tolerance_Days | Low | Pending_Review (Auto_Reconciled when the R3 auto-accept flag is true; default false) |
   | R4_AMOUNT_DIFFERENCE | equal Direction, equal non-empty Normalized_Reference, 0 < absolute Amount_Difference ≤ Amount_Difference_Limit of the currency (and ≤ Amount_Difference_Limit_Bps when configured), absolute Date_Difference_Days ≤ Date_Tolerance_Days | Low | Pending_Review (always) |

2. WHEN a rule is evaluated, THE Reconciliation_Engine SHALL consider only movements that have no Match from a higher-priority rule and that belong to no Ambiguous_Match Anomaly from a higher-priority rule.
3. WHEN a bank movement and a ledger movement are each the only candidate of the other under the current rule, THE Reconciliation_Engine SHALL create one Match with that rule's Confidence_Level and Match_Status, subject to criteria 7, 17 and 18.
4. WHEN a movement has two or more candidates under the current rule, THE Reconciliation_Engine SHALL create one Ambiguous_Match Anomaly covering the movement and the candidates, create one Pending_Review Match for each distinct recorded candidate pair (a pair recorded by several Ambiguous_Match Anomalies yields one Match), and exclude those movements from every lower-priority rule.
5. WHEN R4_AMOUNT_DIFFERENCE creates a Match, THE Reconciliation_Engine SHALL create an Amount_Difference Anomaly for that Match.
6. WHEN a bank movement and a ledger movement have equal non-empty Normalized_Reference and different Currency_Code, THE Reconciliation_Engine SHALL create a Currency_Mismatch Anomaly and no Match for that pair.
7. WHEN two or more movements of the same source share date, Signed_Amount, Currency_Code and Normalized_Reference (or description when the reference is empty), THE Reconciliation_Engine SHALL create a Potential_Duplicate Anomaly and SHALL assign Pending_Review instead of Auto_Reconciled to any Match involving those movements.
8. WHEN a bank movement has no Match after all rules, has a negative Signed_Amount with absolute value ≤ the Fee_Max_Amount of its currency, and has a description containing a Fee_Keyword after normalization, THE Reconciliation_Engine SHALL create a Possible_Bank_Fee Anomaly for that movement.
9. WHEN a movement has no Match after all rules and no Possible_Bank_Fee Anomaly, THE Reconciliation_Engine SHALL create an Unmatched_Bank_Movement or Unmatched_Ledger_Movement Anomaly according to the source.
10. THE Reconciliation_Engine SHALL attach Evidence to every Match and Anomaly, including rule ID and version, involved Movement_IDs, compared field values (Original_Reference, Normalized_Reference and Reference_Match_Kind where references are compared), Confidence_Level, and, for pair-based outcomes, Date_Difference_Days and (only when both movements have equal Currency_Code) Amount_Difference.
11. THE Reconciliation_Engine SHALL derive each Movement_Status as: Auto_Reconciled or Manually_Reconciled when the movement belongs to a Match with that status; otherwise Pending_Review when the movement belongs to a Pending_Review Match; otherwise Unmatched. Matches with status Rejected, Superseded or Reversed SHALL not contribute to Movement_Status.
12. THE Reconciliation_Engine SHALL use these default Rule_Config values: Date_Tolerance_Days 3, R3 auto-accept false, Max_Candidates_Per_Movement 20, Amount_Difference_Limit_Bps unset, Fee_Keywords `COMISION`, `COMMISSION`, `FEE`, `GMF`, `4X1000`, `CHARGE`, and the per-currency values below (configurable demo defaults; a currency without a configured value uses 0, which disables R4_AMOUNT_DIFFERENCE proposals and Possible_Bank_Fee classification for that currency):

   | Currency | Amount_Difference_Limit | Fee_Max_Amount |
   |---|---|---|
   | COP | 5,000.00 | 50,000.00 |
   | USD | 5.00 | 50.00 |
   | EUR | 5.00 | 50.00 |
   | JPY | 500 | 5,000 |
   | KWD | 1.500 | 15.000 |

13. IF the Rule_Config fails validation (Date_Tolerance_Days outside 0–31, negative limits, Amount_Difference_Limit_Bps outside 0–10,000, Max_Candidates_Per_Movement outside 2–100, or a limit for a currency absent from the Currency_Table), THEN THE Reconciliation_Engine SHALL return error code RULE_CONFIG_INVALID and no Reconciliation_Result.
14. IF the input contains a repeated Movement_ID, THEN THE Reconciliation_Engine SHALL return error code DUPLICATE_MOVEMENT_ID and no Reconciliation_Result.
15. THE Reconciliation_Engine SHALL include the engine version and the Rule_Config version in every Reconciliation_Result.
16. WHEN given 5,000 bank movements and 5,000 ledger movements, THE Reconciliation_Engine SHALL meet the performance target measured as defined in Requirement 22.
17. THE Reconciliation_Engine SHALL assign Auto_Reconciled only to a Match whose bank and ledger movements have equal Currency_Code, equal Signed_Amount, equal Direction, equal Account_Scope_ID, both belong to the Run_Scope, satisfy the date condition of the rule, are each the only candidate of the other, and belong to no Ambiguous_Match, Potential_Duplicate or Reference_Collision Anomaly; an equal reference, exact or normalized, SHALL never by itself produce Auto_Reconciled.
18. WHEN two or more movements of the same source share a non-empty Normalized_Reference and are not all members of one Potential_Duplicate Anomaly, THE Reconciliation_Engine SHALL create a Reference_Collision Anomaly for those movements and SHALL assign Pending_Review instead of Auto_Reconciled to any Match involving those movements.
19. WHEN a movement has more candidates than Max_Candidates_Per_Movement under a rule, THE Reconciliation_Engine SHALL record in the Ambiguous_Match Evidence the total candidate count and the first Max_Candidates_Per_Movement candidates ordered by Movement_ID, and SHALL create Pending_Review Matches only for the recorded candidates.
20. THE Reconciliation_Engine SHALL derive each Match ID and Anomaly ID from the rule ID or Anomaly_Type and the sorted involved Movement_IDs, and SHALL select candidates independently of input order.
21. IF the bank and ledger Import_Results of a requested Reconciliation_Run have different Account_Scope_IDs, THEN THE Application_Layer SHALL return error code ACCOUNT_SCOPE_MISMATCH and create no Reconciliation_Run.
22. THE `reconciliation-core` documentation SHALL describe the rule precedence, the conditions of each rule, the exclusion of ambiguous movements from lower-priority rules, the candidate cap and the Auto_Reconciled conditions of criterion 17.

### Requirement 7: Engine correctness properties [P0]

**User Story:** As a judge or future integrator, I want machine-checked invariants of the engine, so that correctness does not depend on example tests alone.

#### Acceptance Criteria

1. FOR ALL generated inputs, each movement SHALL belong to at most one Match whose Match_Status is Auto_Reconciled or Manually_Reconciled (no reuse property).
2. FOR ALL generated inputs, every Match covered by an Ambiguous_Match, Potential_Duplicate or Reference_Collision Anomaly SHALL have Match_Status Pending_Review (no auto-approval of ambiguity property).
3. FOR ALL generated inputs, every Auto_Reconciled Match SHALL have equal Currency_Code and zero Amount_Difference.
4. FOR ALL generated inputs, running the Reconciliation_Engine twice SHALL produce deep-equal Reconciliation_Results (determinism property).
5. FOR ALL generated inputs and permutations of the bank and ledger input order, the Reconciliation_Results SHALL be deep-equal after sorting outputs by ID (permutation invariance property).
6. FOR ALL generated inputs, every input Movement_ID SHALL have exactly one Movement_Status, the output SHALL reference no Movement_ID absent from the input, and Match IDs and Anomaly IDs SHALL be unique (identity property).
7. FOR ALL generated inputs, the Signed_Amount, Original_Amount_Text, Original_Reference and Original_Values of every movement in the output SHALL equal the input values (amount conservation property).
8. FOR ALL generated inputs, per source and currency, the summary total of each Movement_Status SHALL equal the sum of absolute Signed_Amounts of movements with that status, and the status totals SHALL sum to the input total (totals consistency property).
9. FOR ALL generated inputs, every Match and Anomaly SHALL have Evidence whose Movement_IDs all exist in the input, and every Amount_Difference present in Evidence SHALL equal bank Signed_Amount minus ledger Signed_Amount (evidence conservation property).
10. FOR ALL generated inputs, every Auto_Reconciled Match SHALL satisfy every condition of Requirement 6, criterion 17, and every R4_AMOUNT_DIFFERENCE Match SHALL have Match_Status Pending_Review (safe auto-reconciliation property).
11. FOR ALL generated inputs, no movement that belongs to an Ambiguous_Match Anomaly SHALL belong to a Match from a lower-priority rule (ambiguity non-bypass property).
12. FOR ALL generated inputs, each Ambiguous_Match Anomaly SHALL record at most Max_Candidates_Per_Movement candidates per movement (bounded candidates property).
13. THE property generators SHALL include repeated references, references that differ only in characters removed by normalization, identical amounts, opposite Directions with equal references, mixed currencies, different Account_Scope_IDs and amounts above 2^53 Minor_Units.

### Requirement 8: State model, transitions and reversal [P0]

**User Story:** As a reviewer, I want explicit, separate states and an auditable way to undo a confirmed reconciliation, so that each screen shows an unambiguous status and mistakes can be corrected safely.

#### Acceptance Criteria

1. THE Contracts_Package SHALL define Row_Status, Match_Status, Movement_Status and Anomaly_Type as four separate enumerations.
2. THE Application_Layer SHALL permit only these Match_Status transitions: Pending_Review → Manually_Reconciled (approve); Pending_Review → Rejected (reject); Auto_Reconciled → Reversed (reverse); Manually_Reconciled → Reversed (reverse); Pending_Review → Superseded (system, criterion 5); Superseded → Pending_Review (system, criterion 9). The Reconciliation_Engine SHALL create Matches only with Auto_Reconciled or Pending_Review.
3. IF a Manual_Decision requests any other transition, including any transition out of Rejected or Reversed, THEN THE Application_Layer SHALL return error code INVALID_TRANSITION and leave all state unchanged.
4. IF approving a Match would place a movement in a second Auto_Reconciled or Manually_Reconciled Match, THEN THE Application_Layer SHALL return error code MOVEMENT_ALREADY_RECONCILED and leave all state unchanged.
5. WHEN a Match becomes Manually_Reconciled, THE Application_Layer SHALL set Match_Status Superseded on every other Pending_Review Match that shares a movement with that Match, recording the superseding Match ID.
6. WHEN any Match_Status changes, THE Application_Layer SHALL recompute the Movement_Status of the involved movements with the derivation in Requirement 6, criterion 11.
7. FOR ALL generated sequences of approve, reject and reverse decisions on a Reconciliation_Result, the no-reuse and totals consistency properties of Requirement 7 SHALL hold after every decision (state invariant property).
8. WHEN a user reverses an Auto_Reconciled or Manually_Reconciled Match, THE Application_Layer SHALL set Match_Status Reversed, keep the Match, its Evidence and all earlier Manual_Decisions unchanged, and record a Manual_Decision of kind reverse with reason, actor, Clock_Port timestamp and Idempotency_Key.
9. WHEN a Match becomes Reversed, THE Application_Layer SHALL return to Pending_Review every Match superseded by that Match whose movements belong to no other Auto_Reconciled or Manually_Reconciled Match, and recompute Movement_Status so that each freed movement becomes Pending_Review or Unmatched.
10. THE Web_App SHALL list movements freed by a Reversal in the pending movements screen together with the Reversal history.
11. IF a Manual_Decision carries an expected Run_Version different from the current Run_Version, THEN THE Application_Layer SHALL return error code VERSION_CONFLICT and leave all state unchanged; WHEN a Manual_Decision succeeds, THE Application_Layer SHALL increment the Run_Version by 1.
12. WHEN a Manual_Decision arrives, THE Application_Layer SHALL check the Idempotency_Key before the Run_Version, so that a retried decision returns its original outcome.
13. WHILE the In_Memory_Adapter is active, THE Application_Layer SHALL execute state-changing operations of one Reconciliation_Run one at a time within the Node.js process, and the documentation SHALL state that no multi-process or multi-instance guarantee exists.
14. FOR ALL generated sets of concurrent Manual_Decisions submitted with the same expected Run_Version, exactly one decision SHALL succeed, the others SHALL return VERSION_CONFLICT, and no movement SHALL belong to two Auto_Reconciled or Manually_Reconciled Matches (concurrency property).

### Requirement 9: Manual review [P0]

**User Story:** As a reviewer, I want to approve, reject or reverse matches with a reason, so that humans make the final call on uncertain cases.

#### Acceptance Criteria

1. WHEN a user approves, rejects or reverses a Match, THE Application_Layer SHALL record a Manual_Decision with kind, Match ID, reason text of 1 to 500 characters, actor, Clock_Port timestamp, expected Run_Version and Idempotency_Key.
2. WHEN a Manual_Decision arrives with an Idempotency_Key already processed in the same Reconciliation_Run with the same payload, THE Application_Layer SHALL return the original outcome without recording a new Manual_Decision.
3. WHEN a user approves a Match with non-zero Amount_Difference, THE Application_Layer SHALL keep both Signed_Amounts and the Amount_Difference unchanged and create no adjusting movement.
4. THE Web_App SHALL show, for each Match, the Original_Values and normalized values of both movements, Direction, Original_Reference, Normalized_Reference, Reference_Match_Kind, rule ID, Evidence, Amount_Difference, Date_Difference_Days, Confidence_Level, Match_Status and the Manual_Decision history including Reversals.
5. IF an Idempotency_Key already processed in the same Reconciliation_Run arrives with a different payload, THEN THE Application_Layer SHALL return error code IDEMPOTENCY_KEY_CONFLICT and leave all state unchanged.
6. WHEN a user starts a Reversal, THE Web_App SHALL require a reason and an explicit confirmation step before sending the request.
7. IF a Manual_Decision references a Match ID absent from the Reconciliation_Run, THEN THE Application_Layer SHALL return error code MATCH_NOT_FOUND and leave all state unchanged, and THE HTTP_API SHALL respond with the 404 response of Requirement 14, criterion 3.
8. IF a Manual_Decision reason text is empty after trimming or exceeds 500 characters, THEN THE Application_Layer SHALL return error code REASON_INVALID and leave all state unchanged.

### Requirement 10: Anomaly explanations with AI and deterministic fallback [P0]

**User Story:** As a reviewer, I want plain-language explanations of anomalies that cite verified evidence and show uncertainty, so that I can decide faster without the AI deciding for me.

#### Acceptance Criteria

1. THE Anomaly_Analyzer SHALL produce a deterministic Explanation for every Anomaly_Type from Evidence only, containing summary, verified facts, Review_Actions and uncertainty, with identical output for identical Evidence.
2. THE AI_Explainer SHALL access the model only through the LLM_Provider Port, and THE Web_App composition root SHALL select the LLM_Provider implementation.
3. THE Web_App composition root SHALL read AI_Mode from the environment variable `AI_MODE`, and SHALL use AI_Mode `deterministic` when the variable is unset or holds another value.
4. WHEN an AI Explanation is requested, THE AI_Explainer SHALL send only the Anomaly_Type, rule ID, the Evidence, the normalized fields of the involved movements, and imported text fields truncated to 200 characters each and enclosed in delimiters that mark the text as untrusted data.
5. THE AI_Explainer SHALL require the response to conform to the Explanation schema: summary; verified facts, each a claim of Movement_ID (or Evidence), field name, value and Currency_Code for amounts; hypotheses, each labeled as a hypothesis; recommendations as Review_Actions; uncertainty (Low, Medium or High); cited Movement_IDs; and the echoed Anomaly_Type and rule ID.
6. IF the response fails schema validation, cites a Movement_ID absent from the Anomaly Evidence, or contains a Review_Action outside the fixed list, THEN THE AI_Explainer SHALL discard the response and return the deterministic Explanation with Fallback_Reason_Code SCHEMA_INVALID, CITATION_INVALID or REVIEW_ACTION_INVALID respectively.
7. IF the LLM_Provider returns an error or no response within the configured timeout (`AI_TIMEOUT_MS`, default 15,000 ms), THEN THE AI_Explainer SHALL return the deterministic Explanation with Fallback_Reason_Code PROVIDER_ERROR or PROVIDER_TIMEOUT respectively.
8. THE Application_Layer SHALL treat Explanations as read-only annotations, with no use case that changes a Match_Status, amount or movement, or creates a movement, from Explanation content.
9. THE OpenAI_Compatible_Adapter SHALL call the model without tool or function calling and without web access, with a configurable maximum of output tokens (`AI_MAX_OUTPUT_TOKENS`, default 800).
10. WHEN an Explanation is requested for an Anomaly whose Demo_Session ID, Evidence_Hash, provider, model and prompt version match a cached Explanation, THE AI_Explainer SHALL return the cached Explanation without calling the LLM_Provider, and THE AI_Explainer SHALL key every cache entry by Demo_Session ID so that no cached Explanation is returned to another Demo_Session.
11. IF a Demo_Session has already made 20 LLM_Provider calls, THEN THE AI_Explainer SHALL return the deterministic Explanation with fallback reason code AI_QUOTA_EXCEEDED.
12. THE Web_App SHALL label each Explanation as "AI-generated", "Simulated AI (mock provider)" or "Deterministic" according to its Explanation_Source, and SHALL display verified facts, hypotheses with uncertainty, and recommendations in visually separate sections.
13. FOR ALL CSV text fields drawn from a prompt-injection payload corpus, the Explanation returned SHALL satisfy criteria 6, 14 and 15 and all Match_Status values SHALL remain unchanged (injection resistance property).
14. IF a verified fact states a value that differs from the Reconciliation_Result value of the cited field for the cited Movement_ID (including an amount whose Currency_Code differs or that belongs to another movement), states an Amount_Difference, Date_Difference_Days, Match_Status or Movement_Status that differs from the Reconciliation_Result, or the echoed Anomaly_Type or rule ID differs from the Anomaly, THEN THE AI_Explainer SHALL discard the response and return the deterministic Explanation with fallback reason code EVIDENCE_MISMATCH.
15. IF any text field of the response states a monetary amount (a numeric token immediately preceded or followed, ignoring spaces, by a Currency_Code or a currency symbol) that does not equal, in value and Currency_Code, a Signed_Amount, an absolute Signed_Amount or the Amount_Difference of the Anomaly Evidence, THEN THE AI_Explainer SHALL discard the response and return the deterministic Explanation with fallback reason code UNSUPPORTED_AMOUNT.
16. THE Web_App SHALL instantiate the Mock_LLM_Provider only while AI_Mode is `simulated`, and WHILE AI_Mode is `deterministic`, THE Web_App SHALL return deterministic Explanations without calling any LLM_Provider.
17. IF AI_Mode is `real` and `AI_REAL_PROVIDER_ENABLED` is not `true`, or any of `FISCALBRIDGE_LLM_BASE_URL`, `FISCALBRIDGE_LLM_MODEL`, `FISCALBRIDGE_LLM_API_KEY` or a Global_AI_Limits value is empty, THEN THE Web_App SHALL use AI_Mode `deterministic` and log error code AI_REAL_PROVIDER_NOT_CONFIGURED.
18. THE OpenAI_Compatible_Adapter SHALL read its configuration and credentials only from the environment variables named in criterion 17, with no fallback to generic vendor environment variables, credential files or CLI configurations.
19. THE Verification_Suite SHALL test the OpenAI_Compatible_Adapter only against a local stub HTTP server and SHALL fail when a test opens a network connection to a non-local host.
20. IF a real LLM call would exceed any Global_AI_Limits value (`AI_GLOBAL_CALLS_PER_MINUTE`, `AI_GLOBAL_MAX_CONCURRENT`, `AI_GLOBAL_DAILY_CALLS`, `AI_GLOBAL_DAILY_TOKENS`), THEN THE AI_Explainer SHALL return the deterministic Explanation with fallback reason code AI_GLOBAL_LIMIT_REACHED.
21. THE README SHALL state that real AI stays disabled until the owner authorizes the provider, model, API key and budget.

### Requirement 11: Web experience and executive dashboard [P0]

**User Story:** As a hackathon judge, I want a distinctive, fast, accessible interface that tells the reconciliation story, so that I understand the product value within minutes.

#### Acceptance Criteria

1. THE Web_App SHALL provide these screens in English: landing, instant demo, bank import, ledger import, reconciliation configuration, executive dashboard, reconciled transactions, pending movements, anomaly center, match detail with explanations, manual review, and export.
2. THE Web_App dashboard SHALL display, per currency, values returned by the Application_Layer for the current Reconciliation_Run: bank movement count and total, ledger movement count and total, reconciled amount, pending amount, reconciliation rate, and count per Anomaly_Type.
3. THE Application_Layer SHALL compute reconciled amount as the sum of absolute Signed_Amounts of bank movements with Movement_Status Auto_Reconciled or Manually_Reconciled, pending amount as the sum for bank movements with Pending_Review or Unmatched, and reconciliation rate as a percentage equal to reconciled bank movement count divided by bank movement count, rounded half-up to one decimal place with integer arithmetic for display only; WHEN the bank movement count of a currency is 0, THE Application_Layer SHALL return the reconciliation rate as not applicable instead of a number.
4. WHEN the Reconciliation_Run data spans two or more distinct dates, THE Web_App dashboard SHALL display a timeline of reconciled and pending amounts per date.
5. WHILE no Reconciliation_Run exists in the Demo_Session, THE Web_App SHALL show an empty state with actions to start the demo or import files instead of any figures.
6. THE Web_App SHALL provide a movement table with text search over Movement_ID, External_ID, reference and description, filters by Movement_Status, Anomaly_Type, source, Direction, currency, date range and amount range, column sorting, and pages of 50 rows.
7. THE Web_App SHALL render each Movement_Status, Match_Status and Anomaly_Type with a distinct color, icon and text label.
8. THE Web_App reconciliation configuration screen SHALL let the user edit Date_Tolerance_Days, Amount_Difference_Limit and Amount_Difference_Limit_Bps per currency, Fee_Max_Amount per currency, Max_Candidates_Per_Movement, the R3 auto-accept flag and Fee_Keywords, and SHALL display Rule_Config validation issues next to the affected field.
9. THE Web_App SHALL load every user-visible string from a message catalog keyed by message ID, with English as the only P0 locale, and SHALL format amounts from Money with a locale-aware formatter without converting Minor_Units to floating point.
10. THE Web_App SHALL apply a documented FiscalBridge AI design token set (color palette, typography, spacing, logo) through Tailwind CSS configuration.
11. WHEN axe accessibility checks run in Playwright on every screen, THE Web_App SHALL report zero serious or critical violations, and every interactive element SHALL be reachable and operable by keyboard with a visible focus indicator.
12. THE Web_App SHALL render every screen at 375 px and 1440 px viewport widths without page-level horizontal scrolling.
13. THE Web_App SHALL show the notice "Demo with synthetic data. Not production financial software." on the landing screen and in the footer of every screen.
14. WHILE AI_Mode is `simulated`, THE Web_App SHALL show on every screen that displays Explanations the banner "Simulated AI: explanations come from a mock provider, not a real model."

### Requirement 12: Synthetic data and instant demo [P0]

**User Story:** As a presenter, I want a reproducible fictitious scenario and a one-click demo, so that the full story fits in under three minutes and the results are objectively verifiable.

#### Acceptance Criteria

1. WHEN the Demo_Generator runs with a given seed, THE Demo_Generator SHALL write a bank CSV, a ledger CSV and an Expected_Results_Manifest that are byte-identical across runs with that seed.
2. THE Demo_Generator SHALL produce data for a fictitious company with at least 3 cases each of R1_EXACT, R2_REFERENCE, R3_AMOUNT_DATE and R4_AMOUNT_DIFFERENCE matches, and at least 2 cases each of Potential_Duplicate, Ambiguous_Match, Reference_Collision, Possible_Bank_Fee, Unmatched_Bank_Movement, Unmatched_Ledger_Movement, Currency_Mismatch and Validation_Error rows.
3. THE Demo_Generator SHALL use only fictitious names, and account numbers and tax identifiers prefixed with `DEMO-`.
4. WHEN the Verification_Suite imports the generated files and reconciles them with the default Rule_Config, THE Verification_Suite SHALL fail on any difference from the Expected_Results_Manifest.
5. WHEN a user selects "Try instant demo" on the landing screen, THE Web_App SHALL import the sample files into the Demo_Session, run reconciliation and display the dashboard within 5 seconds on a local production build, measured by the Playwright E2E suite from the click until the dashboard figures are visible.
6. THE Web_App SHALL offer the sample CSV files for download on the import screens.
7. THE Demo_Generator SHALL write the bank CSV and the ledger CSV with different Amount_Layouts, each importable with its Default_Bank_Profile or Default_Ledger_Profile.

### Requirement 13: Export [P0]

**User Story:** As an accountant, I want to export reconciliation results safely, so that I can review them in a spreadsheet without risk.

#### Acceptance Criteria

1. WHEN a user requests an export of a Reconciliation_Run, THE Application_Layer SHALL produce a CSV in the Default_Format_Profile with one row per movement containing source, Movement_ID, External_ID, Account_Scope_ID, date, Original_Amount_Text, normalized amount, Direction, Currency_Code, Original_Reference, Normalized_Reference, description, Movement_Status, Match ID, Match_Status, counterpart Movement_ID, rule ID, Amount_Difference, Anomaly_Types and latest Manual_Decision.
2. WHEN a user requests a JSON export, THE Application_Layer SHALL produce the Reconciliation_Result serialized per the Contracts_Package with the Manual_Decisions applied.
3. WHEN a cell of a text column (every column except normalized amount and Amount_Difference) begins with `=`, `+`, `-`, `@`, tab or carriage return, THE Importer SHALL prefix the exported cell with a single quote; the normalized amount and Amount_Difference columns SHALL contain only strings matching `^-?\d+(\.\d+)?$` produced from `bigint` Minor_Units and SHALL receive no prefix.
4. THE Web_App SHALL build export file names from the Reconciliation_Run ID and a fixed suffix only.
5. FOR ALL generated movement lists, exporting to CSV and importing the export with the Default_Format_Profile, Signed_Column layout on the normalized amount column and a Column_Mapping for the exported headers SHALL yield movements with equal Signed_Amount, Direction, date, Currency_Code and Normalized_Reference (round-trip property).

### Requirement 14: Session isolation and retention [P0]

**User Story:** As an anonymous demo user, I want my files and results visible only to me and deleted automatically, so that a public demo exposes no one else's data.

#### Acceptance Criteria

1. WHEN a request that stores data (instant demo or import) arrives without a valid session cookie, THE Web_App SHALL create a Demo_Session with an ID of at least 128 random bits from the ID_Generator_Port stored in an HttpOnly, SameSite=Lax cookie that is Secure in production. Page visits and other requests without a valid session cookie SHALL be answered without creating a Demo_Session (empty results or the uniform 404) and SHALL clear a stale cookie. (Amended in FB-SEC-01 and FB-CERT-01: sessions are created lazily, so anonymous visits never consume Max_Active_Sessions.)
2. THE Application_Layer SHALL require a Demo_Session ID in every use case, and every Persistence_Port query SHALL filter by that ID and, for run data, by Reconciliation_Run ID.
3. IF a request references a resource of another Demo_Session, THEN THE HTTP_API SHALL respond with the same 404 response used for a non-existent resource.
4. THE Application_Layer SHALL bind each Reconciliation_Run to immutable copies of the Import_Results used, so that later imports leave existing runs unchanged.
5. WHEN a Demo_Session has been inactive for the Session_TTL (Web_App default 30 minutes, see glossary), THE Application_Layer SHALL delete all data of that Demo_Session, including cached Explanations, idempotency records and Audit_Log records, and then append one Audit_Log record of the deletion.
6. WHEN a user selects "Delete my data", THE Application_Layer SHALL delete all data of the Demo_Session, including its Audit_Log records, and then append one Audit_Log record of the deletion containing only the fields of Requirement 16, criterion 1.
7. IF an import or Reconciliation_Run creation request would make a Demo_Session exceed 20 imports or 20 Reconciliation_Runs, THEN THE HTTP_API SHALL respond with HTTP 429 and error code SESSION_LIMIT_EXCEEDED.
8. WHEN two Demo_Sessions run the demo concurrently, THE Verification_Suite isolation test SHALL confirm that neither session can read the other's imports, runs, decisions or Explanations.
9. IF creating a Demo_Session would exceed Max_Active_Sessions, or storing an import would exceed Max_Stored_Movements, THEN THE HTTP_API SHALL respond with HTTP 503 and error code CAPACITY_EXCEEDED and leave existing session data unchanged.
10. WHEN creating a Demo_Session finds Max_Active_Sessions reached, THE Web_App SHALL first delete the Demo_Sessions past the Session_TTL and, if none was deleted, delete the single least recently active Demo_Session that has been inactive for at least the Activity_Protection_Window, with one `expire_session` Audit_Log record whose outcome code is `CAPACITY_RECLAIMED`; a Demo_Session active within the Activity_Protection_Window SHALL never be deleted for capacity, and when no Demo_Session qualifies criterion 9 applies.
11. THE HTTP_API SHALL limit new Demo_Sessions to 30 per minute per process (HTTP 429 RATE_LIMIT_EXCEEDED) and, only when `FISCALBRIDGE_TRUSTED_PROXY_HOPS` declares 1 to 5 trusted reverse proxies, to 5 per 10 minutes per client address, taken from the X-Forwarded-For entry that many positions from the right and hashed before use; with the default 0 THE HTTP_API SHALL read no forwarding header (X-Forwarded-For, X-Real-IP, Forwarded or CDN headers) for any decision. (Added in FB-CERT-01.)
12. THE Persistence_Port adapter SHALL keep the deletion Audit_Log records of erased Demo_Sessions bounded (In_Memory_Adapter default 1,000, maxRetainedDeletionRecords), dropping the oldest first as a retention-driven deletion; the Audit_Log records of live Demo_Sessions SHALL never be dropped by this bound, and repeated deletions of the same or of unknown session IDs SHALL NOT grow stored data beyond it. (Added in FB-RELEASE-PREP-01.)

### Requirement 15: Persistence ports and in-memory adapter [P0]

**User Story:** As a developer, I want persistence behind ports with an in-memory default, so that the demo works without a database and a database can be added without touching the domain.

#### Acceptance Criteria

1. THE Application_Layer SHALL define Persistence_Port interfaces for Import_Results, Reconciliation_Runs, Manual_Decisions, Explanations, idempotency records, Audit_Log and Demo_Sessions.
2. THE In_Memory_Adapter SHALL implement every Persistence_Port and pass a shared adapter contract test suite.
3. WHEN a Reconciliation_Run or a Manual_Decision with its resulting status changes is saved, THE Persistence_Port implementation SHALL check the expected Run_Version and store all records of that operation or none, as one atomic step.
4. THE `reconciliation-persistence` documentation SHALL state that the In_Memory_Adapter loses all data on process restart, is not durable enterprise storage and provides no distributed guarantees.
5. THE Application_Layer SHALL provide deterministic test implementations of the Clock_Port and ID_Generator_Port for use in tests and examples.
6. WHEN a Reconciliation_Run creation request arrives with an Idempotency_Key already processed in the same Demo_Session, THE Application_Layer SHALL return the existing Reconciliation_Run without creating a new one when the payload is equal, and SHALL return error code IDEMPOTENCY_KEY_CONFLICT without creating a Reconciliation_Run when the payload differs.
7. THE In_Memory_Adapter SHALL enforce the Capacity_Limits.

### Requirement 16: Audit log [P0]

**User Story:** As an auditor, I want a trace of relevant operations, so that every decision can be reconstructed.

#### Acceptance Criteria

1. WHEN an import, Reconciliation_Run creation, Manual_Decision (approve, reject or reverse), export, Explanation request or data deletion completes or fails, THE Application_Layer SHALL append an Audit_Log record with record ID, Clock_Port timestamp, Demo_Session ID hash as actor, action, entity IDs, Run_Version where applicable and outcome code.
2. THE Audit_Log records and application logs SHALL contain only the fields in criterion 1 plus error codes, excluding API keys, cookie values, raw file content and LLM prompts.
3. THE Persistence_Port for the Audit_Log SHALL provide append and read operations only, with deletion limited to retention-driven or user-requested session deletion.
4. THE Application_Layer SHALL record every audited operation of criterion 1 or reject it. THE Persistence_Port SHALL bound the Audit_Log per live Demo_Session (In_Memory_Adapter default 2,000 records) and across the process (default 50,000 records, in addition to the stored-bytes limit); a write that would exceed a bound SHALL be refused with `SESSION_LIMIT_EXCEEDED` (session bound) or `CAPACITY_EXCEEDED` (process bound), storing nothing and dropping no earlier record. An import, a Reconciliation_Run creation and a Manual_Decision SHALL be stored in the same atomic step as their Audit_Log records, so a refused write leaves the financial state unchanged; an export and an Explanation request SHALL be refused before any work. Refused records SHALL be counted (`refusedAuditRecords`). Deletion records are exempt, so "Delete my data" always succeeds and frees the session's records. (Added in FB-FINAL-01.)

### Requirement 17: HTTP API and application security [P0]

**User Story:** As the product owner, I want the public demo protected against common web and data attacks, so that it is safe to publish.

#### Acceptance Criteria

1. THE FiscalBridge_AI SHALL publish an OpenAPI 3.1 document describing every HTTP_API endpoint, and THE Verification_Suite SHALL fail when an HTTP_API response does not conform to that document.
2. IF a request body, query or path parameter fails schema validation, THEN THE HTTP_API SHALL respond with HTTP 400, a list of error codes and field paths, and no stack trace.
3. IF a request body exceeds 2 MB plus 64 KB, THEN THE HTTP_API SHALL respond with HTTP 413 and error code PAYLOAD_TOO_LARGE.
4. IF a Demo_Session exceeds 60 HTTP_API requests per minute, or 5 Explanation requests per minute, THEN THE HTTP_API SHALL respond with HTTP 429 and error code RATE_LIMIT_EXCEEDED.
5. THE Web_App SHALL render imported text and Explanation text as escaped text only, and THE Verification_Suite SHALL fail when an XSS payload corpus placed in CSV fields executes script in the E2E tests.
6. THE Web_App SHALL send Content-Security-Policy (including `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` headers on every response.
7. THE Importer SHALL process uploaded files in memory, and THE FiscalBridge_AI SHALL derive no file system path from user input.
8. THE FiscalBridge_AI SHALL read secrets only from the environment variables named in `.env.example`, SHALL ship a `.env.example` with placeholder values only, and SHALL exclude `.env*` files other than `.env.example` from Git.

### Requirement 18: Verification gates and testing discipline [P0]

**User Story:** As a judge or maintainer, I want one reproducible command that proves quality, so that PASS claims are backed by real execution.

#### Acceptance Criteria

1. THE Verification_Suite SHALL provide `npm run verify`, which runs in order: dependency-rule checks, typecheck, lint, build, unit tests, property tests, integration tests (including concurrency tests), portability test, security tests, Playwright E2E tests, performance benchmark, `npm audit` (failing on high or critical), a secrets scan of the repository including `.kiro`, and a license check against a license allowlist file versioned in the repository, after a clean `npm ci`, and SHALL exit with a non-zero status when any gate fails.
2. THE Verification_Suite SHALL run every fast-check property with at least 100 runs and a seed read from `FC_SEED` (with a fixed default), and SHALL print the seed and counterexample path on failure.
3. WHEN a property test finds a counterexample, THE Verification_Suite SHALL gain a named regression unit test for that counterexample, recorded failing before the fix (RED) and passing after the fix (GREEN).
4. THE Verification_Suite SHALL include boundary tests for zero amounts, the maximum amount, amount text of 40 and 41 characters, amounts above 2^53 Minor_Units, negative amounts, Scale 0 and Scale 3 currencies, 29 February in leap and non-leap years, invalid dates such as 2026-02-30, each supported regional format, separator-ambiguous inputs (such as `1.234` with decimal separator `,` and no thousands separator, and `1,23` with thousands separator `,`), each Amount_Layout and Sign_Convention including Invert_Sign, each row error code of Requirement 5, mixed currencies, and malformed CSV (unbalanced quotes, ragged rows, byte order mark, empty file).
5. THE Playwright E2E suite SHALL cover the flow landing → instant demo → dashboard → anomaly center → explanation (AI_Mode `simulated`, asserting the "Simulated AI" label) → approve, reject and reverse → export, and SHALL assert the downloaded export content against the Expected_Results_Manifest with the decisions applied.
6. THE project documentation SHALL report a verification gate as PASS only with output captured from an actual execution of that gate.

### Requirement 19: Hackathon delivery and Kiro evidence [P0]

**User Story:** As the product owner, I want complete, sanitized submission material, so that judges can run, understand and evaluate the project.

#### Acceptance Criteria

1. THE FiscalBridge_AI repository SHALL keep `.kiro/steering`, `.kiro/specs` and `.kiro/hooks` versioned, free of secrets, personal data and references to private products.
2. THE FiscalBridge_AI repository SHALL contain `docs/hackathon/kiro-development-evidence.md` listing only Kiro features actually used, each with a link to a repository artifact.
3. THE FiscalBridge_AI repository SHALL contain an English `README.md` with problem statement, features, architecture diagram, quick start of at most 5 commands, verification instructions, the synthetic-data disclaimer, the AI_Mode description and the Apache License 2.0 license statement.
4. THE FiscalBridge_AI repository SHALL contain a public, generic `docs/integration/erp-integration-blueprint.md` describing integration through the packages, their Ports and adapters, or the HTTP_API, covering stable External_IDs, Account_Scope_IDs, tenant isolation, idempotency keys, optimistic versioning, versioned contracts, audit, retention, exact amounts and layer separation, with no claim of certified compatibility, no names of private products and no references to proprietary architectures.
5. THE FiscalBridge_AI repository SHALL contain a reusable module inventory and public API documentation for each domain package.
6. THE Verification_Suite SHALL generate a dependency and license inventory file from the installed dependency tree.
7. THE FiscalBridge_AI repository SHALL contain the Apache License 2.0 `LICENSE` file and declare `Apache-2.0` in every `package.json`.
8. WHILE the owner has not authorized publication, THE FiscalBridge_AI repository SHALL remain private, and the secrets and IP audit checklist SHALL record publication status as not authorized.
9. THE FiscalBridge_AI repository SHALL contain in `docs/hackathon/` a Devpost description, a video script of at most 3 minutes following problem → import → deterministic reconciliation → anomaly detection → AI explanation → human review → final result, and a secrets and IP audit checklist.
10. THE FiscalBridge_AI repository SHALL contain Docker Compose based instructions for an isolated deployment of the Web_App.

### Requirement 20: PostgreSQL persistence [P1]

**User Story:** As a developer, I want a PostgreSQL adapter behind the existing ports, so that runs survive restarts without changing the domain.

#### Acceptance Criteria

1. THE PostgreSQL_Adapter SHALL implement every Persistence_Port and pass the shared adapter contract test suite against a real PostgreSQL 18 instance.
2. THE FiscalBridge_AI Docker Compose file SHALL define a dedicated PostgreSQL 18 container named `fiscalbridge-postgres` with its own named volume and host port 55432 (configurable by environment variable).
3. THE PostgreSQL_Adapter SHALL apply versioned migrations that build the schema from an empty database, and applying the migrations a second time SHALL change nothing.
4. THE PostgreSQL_Adapter SHALL store Minor_Units in `NUMERIC(38,0)` columns alongside Currency_Code and Scale, with no floating-point column types for amounts (`BIGINT` is excluded because Amount_Text_Limits allow values up to 10^19).
5. THE PostgreSQL_Adapter SHALL use parameterized queries for every statement that includes external values.
6. THE PostgreSQL_Adapter SHALL include the Demo_Session ID in every table holding session data and in every query filter on those tables.
7. WHERE `DATABASE_URL` is unset, THE Web_App SHALL use the In_Memory_Adapter.
8. THE PostgreSQL_Adapter SHALL perform the expected Run_Version check and the writes of one operation in one database transaction, so that the concurrency property of Requirement 8 holds across processes.

### Requirement 21: Group matching and manual pairing [P1]

**User Story:** As an accountant, I want one-to-many and many-to-one proposals and manual pairing of previously unrelated movements, so that I can reconcile split or consolidated payments.

#### Acceptance Criteria

1. WHERE group matching is enabled in the Rule_Config, THE Reconciliation_Engine SHALL propose a Movement_Group when one unmatched movement equals the exact sum of 2 to 5 unmatched movements of the other source with the same Currency_Code, Direction and Account_Scope_ID and dates within Date_Tolerance_Days, with Match_Status Pending_Review, evaluating at most Max_Candidates_Per_Movement candidate movements per movement.
2. WHEN a user selects one Unmatched bank movement and one Unmatched ledger movement with the same Currency_Code, Direction and Account_Scope_ID and provides a reason, expected Run_Version and Idempotency_Key, THE Application_Layer SHALL record a Manual_Decision of kind pair and create a Manually_Reconciled Match with rule ID MANUAL, a Match ID derived from MANUAL, the sorted Movement_IDs and the Idempotency_Key, and the Amount_Difference as Evidence.
3. WHERE group matching is enabled, THE Reconciliation_Engine SHALL satisfy every property of Requirement 7, applied to Movement_Groups as well as Matches.
4. IF a manual pairing request selects a movement whose Movement_Status is not Unmatched, or two movements that differ in Currency_Code, Direction or Account_Scope_ID, THEN THE Application_Layer SHALL return error code MANUAL_PAIR_INVALID and leave all state unchanged.

### Requirement 22: Reproducible performance benchmark [P0]

**User Story:** As a maintainer, I want a reproducible benchmark with adversarial scenarios, so that the 5-second target is backed by measured results instead of claims.

#### Acceptance Criteria

1. THE Benchmark_Runner SHALL generate, from a fixed default seed, datasets of 5,000 bank movements and 5,000 ledger movements for these scenarios: Typical (case distribution of the Demo_Generator), Repeated_References (every movement of a currency uses one of 10 references), Identical_Amounts (every movement shares one Signed_Amount and currency), and Large_Ambiguity (groups of 50 mutually compatible candidates).
2. THE Benchmark_Runner SHALL run each scenario 2 times as warm-up and 10 times measured, and SHALL report median and p95 wall time of the Reconciliation_Engine call and peak heap usage.
3. THE Benchmark_Runner SHALL record CPU model, core count, total memory, operating system, Node.js version, commit hash and seed with every result.
4. WHEN the median wall time of every scenario is at most 5 seconds, THE Verification_Suite SHALL report the benchmark gate as PASS; IF the median of any scenario exceeds 5 seconds, THEN THE Verification_Suite SHALL report the benchmark gate as FAIL with the measured values.
5. THE Reconciliation_Engine SHALL find candidates through indexes keyed by Currency_Code, Signed_Amount, Normalized_Reference and date, without comparing every bank-ledger pair.
6. THE FiscalBridge_AI repository SHALL contain `docs/benchmarks/engine-benchmark.md` with results copied from an actual Benchmark_Runner execution.
