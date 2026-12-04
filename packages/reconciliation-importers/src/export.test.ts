import type { Anomaly, Evidence, ImportResult, ManualDecision, Match, Movement, ReconciliationResult } from "@fiscalbridge/financial-contracts";
import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv/parse.js";
import { EXPORT_COLUMNS, EXPORT_REIMPORT_MAPPING, exportCsv, neutralizeTextCell, type ExportableRun } from "./export.js";
import { importCsv } from "./import.js";
import { defaultBankProfile, defaultLedgerProfile } from "./profile.js";

const SCOPE = "DEMO-ACC-001";
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const AMOUNT_PATTERN = /^-?\d+(\.\d+)?$/;

function imported(text: string, profile: Parameters<typeof importCsv>[1]): ImportResult {
  const result = importCsv(utf8(text), profile, SCOPE);
  if (!result.ok) throw new Error(`importCsv failed: ${result.error}`);
  expect(result.value.rejectedRows).toBe(0);
  return result.value;
}

const bankImport = imported(
  [
    "date,amount,currency,reference,description,external_id",
    "2026-03-01,1500.25,COP,REF-001,Payment A,TX-1",
    '2026-03-02,-20,USD,"=HYPERLINK(""x"")","@fee, ""quoted""",',
    '2026-03-03,90071992547409.93,COP,-ABC,"line1\nline2",TX-3',
    "2026-03-04,-90071992547409.93,COP,+X,Placeholder,",
  ].join("\n"),
  defaultBankProfile({ date: "date", amount: "amount", currency: "currency", reference: "reference", description: "description", externalId: "external_id" }),
);

const ledgerImport = imported(
  ["date,debit,credit,reference,description", "2026-03-01,1500.25,,REF-001,Payment A", "2026-03-02,,20.00,REF-X,Placeholder"].join("\n"),
  defaultLedgerProfile({ date: "date", debit: "debit", credit: "credit", reference: "reference", description: "description" }),
);

function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`missing index ${String(index)}`);
  return value;
}

// Descriptions starting with tab or CR are set directly on the movements.
const bank: Movement[] = bankImport.movements.map((m, i) => (i === 3 ? { ...m, description: "\tTabbed" } : m));
const ledger: Movement[] = ledgerImport.movements.map((m, i) => (i === 1 ? { ...m, description: "\rCR start" } : m));
const [b1, b2, b3, b4] = [at(bank, 0), at(bank, 1), at(bank, 2), at(bank, 3)];
const [l1, l2] = [at(ledger, 0), at(ledger, 1)];

const run: ExportableRun = { bankImport: { ...bankImport, movements: bank }, ledgerImport: { ...ledgerImport, movements: ledger } };

function evidence(ruleId: string, movementIds: string[], amountDifference?: Movement["signedAmount"]): Evidence {
  return {
    ruleId,
    ruleVersion: 1,
    movementIds,
    comparedFields: {},
    confidenceLevel: "Low",
    ...(amountDifference === undefined ? {} : { amountDifference }),
  };
}

const diff = b4.signedAmount.minorUnits - l2.signedAmount.minorUnits; // -9007199254738993n, beyond 2^53
const matches: Match[] = [
  {
    matchId: "M-A",
    ruleId: "R1_EXACT",
    bankMovementId: b1.movementId,
    ledgerMovementId: l1.movementId,
    evidence: evidence("R1_EXACT", [b1.movementId, l1.movementId], { minorUnits: 0n, currency: "COP", scale: 2 }),
    confidenceLevel: "High",
    status: "Auto_Reconciled",
  },
  {
    matchId: "M-B",
    ruleId: "R3_AMOUNT_DATE",
    bankMovementId: b1.movementId,
    ledgerMovementId: l2.movementId,
    evidence: evidence("R3_AMOUNT_DATE", [b1.movementId, l2.movementId]),
    confidenceLevel: "Low",
    status: "Rejected",
  },
  {
    matchId: "M-C",
    ruleId: "R4_AMOUNT_DIFFERENCE",
    bankMovementId: b4.movementId,
    ledgerMovementId: l2.movementId,
    evidence: evidence("R4_AMOUNT_DIFFERENCE", [b4.movementId, l2.movementId], { minorUnits: diff, currency: "COP", scale: 2 }),
    confidenceLevel: "Low",
    status: "Manually_Reconciled",
  },
];
const anomalies: Anomaly[] = [
  { anomalyId: "A-2", type: "Amount_Difference", movementIds: [b4.movementId, l2.movementId], evidence: evidence("R4_AMOUNT_DIFFERENCE", [b4.movementId, l2.movementId]) },
  { anomalyId: "A-1", type: "Ambiguous_Match", movementIds: [b4.movementId, l2.movementId], evidence: evidence("R4_AMOUNT_DIFFERENCE", [b4.movementId, l2.movementId]) },
  { anomalyId: "A-3", type: "Unmatched_Bank_Movement", movementIds: [b2.movementId], evidence: evidence("UNMATCHED", [b2.movementId]) },
];
const result: ReconciliationResult = {
  contractVersion: 1,
  engineVersion: 1,
  ruleConfigVersion: 1,
  matches,
  anomalies,
  movementStatus: {
    [b1.movementId]: "Auto_Reconciled",
    [b2.movementId]: "Unmatched",
    [b3.movementId]: "Unmatched",
    [b4.movementId]: "Manually_Reconciled",
    [l1.movementId]: "Auto_Reconciled",
    [l2.movementId]: "Manually_Reconciled",
  },
  summaryByCurrency: {},
};

function decision(kind: ManualDecision["kind"], matchId: string, timestamp: string, key: string): ManualDecision {
  return {
    contractVersion: 1,
    kind,
    matchId,
    reason: "Checked against the statement",
    actor: "a".repeat(64),
    timestamp,
    expectedRunVersion: 0,
    idempotencyKey: key,
  };
}
const decisions: ManualDecision[] = [
  decision("reject", "M-B", "2026-03-10T10:00:00.000Z", "00000000-0000-4000-8000-000000000001"),
  decision("approve", "M-C", "2026-03-10T11:00:00.000Z", "00000000-0000-4000-8000-000000000002"),
];

function rows(csv: string): Record<string, string>[] {
  const parsed = parseCsv(csv, ",");
  if (!parsed.ok) throw new Error(`parseCsv failed: ${parsed.error}`);
  const header = parsed.value.header.fields;
  return parsed.value.rows.map((row) => Object.fromEntries(header.map((name, i) => [name, at(row.fields, i)])));
}

const csv = exportCsv(run, result, { decisions });
const exported = rows(csv);
const byId = (movementId: string): Record<string, string> => {
  const found = exported.find((row) => row["movement_id"] === movementId);
  if (found === undefined) throw new Error(`no row for ${movementId}`);
  return found;
};

describe("exportCsv: layout", () => {
  it("writes the Requirement 13.1 header and one CRLF record per movement, bank first, by row number", () => {
    expect(csv.startsWith(`${EXPORT_COLUMNS.join(",")}\r\n`)).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(exported.map((row) => [row["source"], row["movement_id"]])).toEqual([
      ["bank", b1.movementId],
      ["bank", b2.movementId],
      ["bank", b3.movementId],
      ["bank", b4.movementId],
      ["ledger", l1.movementId],
      ["ledger", l2.movementId],
    ]);
  });

  it("fills movement, match, anomaly and decision columns", () => {
    expect(byId(b1.movementId)).toEqual({
      source: "bank",
      movement_id: b1.movementId,
      external_id: "TX-1",
      account_scope_id: SCOPE,
      date: "2026-03-01",
      original_amount_text: "1500.25",
      normalized_amount: "1500.25",
      direction: "Inflow",
      currency: "COP",
      original_reference: "REF-001",
      normalized_reference: "REF001",
      description: "Payment A",
      movement_status: "Auto_Reconciled",
      match_id: "M-A",
      match_status: "Auto_Reconciled",
      counterpart_movement_id: l1.movementId,
      rule_id: "R1_EXACT",
      amount_difference: "0.00",
      anomaly_types: "",
      latest_manual_decision: "reject",
    });
    const ledgerRow = byId(l2.movementId);
    expect([ledgerRow["match_id"], ledgerRow["counterpart_movement_id"], ledgerRow["anomaly_types"], ledgerRow["latest_manual_decision"]]).toEqual([
      "M-C",
      b4.movementId,
      "Ambiguous_Match;Amount_Difference",
      "approve",
    ]);
    const unmatched = byId(b2.movementId);
    expect([unmatched["match_id"], unmatched["amount_difference"], unmatched["anomaly_types"], unmatched["latest_manual_decision"]]).toEqual([
      "",
      "",
      "Unmatched_Bank_Movement",
      "",
    ]);
  });
});

describe("exportCsv: formula-injection neutralization", () => {
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])("prefixes text starting with %j", (value) => {
    expect(neutralizeTextCell(value)).toBe(`'${value}`);
  });

  it.each(["", "A=1", "'=1", " =1", "1-2"])("leaves %j unchanged", (value) => {
    expect(neutralizeTextCell(value)).toBe(value);
  });

  it("prefixes text cells in the export, including text that starts with '-'", () => {
    expect(byId(b2.movementId)["original_reference"]).toBe("'=HYPERLINK(\"x\")");
    expect(byId(b2.movementId)["original_amount_text"]).toBe("'-20");
    expect(byId(b2.movementId)["description"]).toBe("'@fee, \"quoted\"");
    expect(byId(b3.movementId)["original_reference"]).toBe("'-ABC");
    expect(byId(b4.movementId)["original_reference"]).toBe("'+X");
    expect(byId(b4.movementId)["description"]).toBe("'\tTabbed");
    expect(byId(l2.movementId)["description"]).toBe("'\rCR start");
  });

  it("never prefixes amount columns, including negatives and values above 2^53 minor units", () => {
    for (const row of exported) {
      expect(row["normalized_amount"]).toMatch(AMOUNT_PATTERN);
      const difference = row["amount_difference"] ?? "";
      if (difference !== "") expect(difference).toMatch(AMOUNT_PATTERN);
    }
    expect(byId(b2.movementId)["normalized_amount"]).toBe("-20.00");
    expect(byId(b3.movementId)["normalized_amount"]).toBe("90071992547409.93");
    expect(byId(b4.movementId)["normalized_amount"]).toBe("-90071992547409.93");
    expect(byId(b4.movementId)["amount_difference"]).toBe("-90071992547389.93");
    expect(byId(l2.movementId)["amount_difference"]).toBe("-90071992547389.93");
  });
});

describe("exportCsv: RFC 4180 quoting", () => {
  it("quotes cells with the delimiter, quotes, CR or LF and doubles inner quotes", () => {
    expect(csv).toContain(`,"'=HYPERLINK(""x"")",`);
    expect(csv).toContain(`,"'@fee, ""quoted""",`);
    expect(csv).toContain(`,"line1\nline2",`);
    expect(csv).toContain(`,"'\rCR start",`);
    expect(byId(b3.movementId)["description"]).toBe("line1\nline2");
  });
});

describe("exportCsv: determinism", () => {
  it("yields identical output for repeated calls and permuted inputs", () => {
    const permutedRun: ExportableRun = {
      bankImport: { ...run.bankImport, movements: [...bank].reverse() },
      ledgerImport: { ...run.ledgerImport, movements: [...ledger].reverse() },
    };
    const permutedResult: ReconciliationResult = { ...result, matches: [...matches].reverse(), anomalies: [...anomalies].reverse() };
    expect(exportCsv(run, result, { decisions })).toBe(csv);
    expect(exportCsv(permutedRun, permutedResult, { decisions })).toBe(csv);
  });

  it("picks the later decision on equal timestamps by recorded order", () => {
    const sameTime = [
      decision("reject", "M-B", "2026-03-10T10:00:00.000Z", "00000000-0000-4000-8000-000000000003"),
      decision("reverse", "M-A", "2026-03-10T10:00:00.000Z", "00000000-0000-4000-8000-000000000004"),
    ];
    expect(byIdIn(exportCsv(run, result, { decisions: sameTime }), b1.movementId)["latest_manual_decision"]).toBe("reverse");
  });
});

function byIdIn(text: string, movementId: string): Record<string, string> {
  const found = rows(text).find((row) => row["movement_id"] === movementId);
  if (found === undefined) throw new Error(`no row for ${movementId}`);
  return found;
}

describe("exportCsv: re-import with EXPORT_REIMPORT_MAPPING", () => {
  it("re-imports equal Signed_Amount, Direction, date, currency and Normalized_Reference", () => {
    const reimported = importCsv(utf8(csv), defaultBankProfile({ ...EXPORT_REIMPORT_MAPPING }), SCOPE);
    if (!reimported.ok) throw new Error(`importCsv failed: ${reimported.error}`);
    expect(reimported.value.rejectedRows).toBe(0);
    const project = (m: Movement): unknown[] => [m.signedAmount, m.direction, m.date, m.normalizedReference];
    expect(reimported.value.movements.map(project)).toEqual([...bank, ...ledger].map(project));
  });
});
