// Imports an in-memory bank CSV with one valid row and two invalid rows. Every row is either an
// accepted movement or a Row_Error, so accepted and rejected rows add up to the total.
import type { Result } from "@fiscalbridge/financial-contracts";
import { defaultBankProfile, importCsv } from "@fiscalbridge/reconciliation-importers";

function expectOk<T, E extends string>(result: Result<T, E>, label: string): T {
  if (!result.ok) {
    throw new Error(`${label} failed: ${result.error}`);
  }
  return result.value;
}

const CSV = [
  "Date,Transaction ID,Description,Reference,Amount,Currency",
  "2026-03-02,DEMO-TX-100001,Demo transfer,DEMO-REF-1,1500.00,COP",
  "2026-02-30,DEMO-TX-100002,Impossible calendar day,DEMO-REF-2,10.00,COP",
  "2026-03-04,DEMO-TX-100003,Zero amount row,DEMO-REF-3,0.00,COP",
].join("\n");

const profile = defaultBankProfile({
  date: "Date",
  amount: "Amount",
  currency: "Currency",
  reference: "Reference",
  description: "Description",
  externalId: "Transaction ID",
});
const imported = expectOk(importCsv(new TextEncoder().encode(CSV), profile, "DEMO-ACC-001"), "import");

console.log(
  `total rows ${String(imported.totalRows)}, accepted ${String(imported.acceptedRows)}, rejected ${String(imported.rejectedRows)}`,
);
for (const rowError of imported.rowErrors) {
  console.log(`row ${String(rowError.rowNumber)} rejected with ${rowError.code}: ${rowError.message}`);
}
if (imported.acceptedRows + imported.rejectedRows !== imported.totalRows) {
  throw new Error("accepted and rejected rows do not add up to the total");
}
if (imported.acceptedRows !== 1 || imported.rejectedRows !== 2) {
  throw new Error("expected one accepted row and two rejected rows");
}
