# Demo video script: FiscalBridge AI (draft)

> **Draft.** Target length 2:45. Hard limit: under 3:00. Story order follows the owner's requirement: problem, import, deterministic reconciliation, anomaly detection, AI explanation, human review, final result.

## Recording rules

- Record on the machine where the project runs, using the local build.
- Reset demo data before recording. Start from the landing page.
- Show the expected counts below only if the screen shows them. The numbers come from `fixtures/demo/expected-results-manifest.json`. If the screen shows different numbers, stop and investigate. Do not edit the video to match.
- Show the "Simulated AI" label every time an explanation appears. Never call the explanations real AI.
- Keep the synthetic-data notice visible in the footer.
- Use no third-party trademarks without permission and no copyrighted music.
- Upload to YouTube. The owner decides which account publishes it.

## Timeline

| Time | Screen | Narration | On screen |
|---|---|---|---|
| 0:00 to 0:12 | Landing page | "Accountants match every bank line to the ledger by hand. FiscalBridge AI makes that matching rule-based, and it shows the evidence for each decision." | Title. "Demo with synthetic data. Not production financial software." |
| 0:12 to 0:30 | Import screens. Click **Try instant demo**. | "This loads two fictitious files, a bank statement and a company ledger. Each import uses an explicit profile. Rows that cannot be read appear as row errors, not as silent drops." | Expected: bank 34 rows, 29 accepted; ledger 28 rows, 24 accepted. |
| 0:30 to 0:50 | Configuration and dashboard after the run | "The engine runs four rules in a fixed order. Automatic reconciliation happens only for unambiguous matches. Amount differences always go to review." | Expected: 21 matches, 6 auto-reconciled, 15 pending review. |
| 0:50 to 1:10 | Anomaly center | "The anomaly center lists what needs attention: ambiguous candidates, possible duplicates, reference collisions, currency mismatches, bank fees and unmatched movements. Each item shows its evidence." | Expected: 26 anomalies, by type. |
| 1:10 to 1:35 | One anomaly, with its explanation | "The explanation describes the anomaly in plain language. In this demo it comes from a mock provider, and the screen says so. An explanation can never change a match, an amount or a status." | "Simulated AI: explanations come from a mock provider, not a real model." |
| 1:35 to 2:05 | Match detail: approve, reject, reverse | "A reviewer decides. Each decision needs a reason and moves the run version forward by one. A repeated request replays the original result, so nothing is applied twice. Earlier decisions stay in the record." | Show the run version before and after each decision. |
| 2:05 to 2:20 | Export | "When review is done, the run exports to CSV. Spreadsheet formula characters in text cells are neutralized." | Export file name. Open the CSV. |
| 2:20 to 2:35 | Editor with `.kiro` folders and the P22 regression test | "The project was built with Kiro. Requirements, design and tasks live in spec files. Steering files hold the financial rules. A property-based test found a concurrency bug, and a regression test now keeps that case." | `.kiro/specs/fiscalbridge-ai`, `.kiro/steering`, `tests/regressions/p22-concurrent-duplicate-stale-key-read.test.ts` |
| 2:35 to 2:45 | Closing card | "FiscalBridge AI. Deterministic decisions. Explanations that cannot decide. Demo with synthetic data. Not production financial software." | Repository URL [PENDING]. License: Apache-2.0. Notice repeated. |

## Checks before publishing the video

- Total length under 3:00 in the final export.
- Every number on screen matches the app, not only the manifest.
- The phrase "real AI" does not appear, and the simulated label is visible in every explanation shot.
- No personal data, customer data, credentials or private product names appear on screen. Check browser tabs and terminal history.
- The repository URL on the closing card is current.
