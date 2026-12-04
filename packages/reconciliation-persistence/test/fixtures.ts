/**
 * Synthetic, valid contract values for persistence tests. All data is fictitious
 * (`DEMO-` account scope). Builders are deterministic: equal arguments give
 * deep-equal values.
 */
import {
  sha256Hex,
  type AuditRecord,
  type ExplanationRecord,
  type IdempotencyRecord,
  type ImportProfile,
  type ImportRecord,
  type ImportResult,
  type ManualDecision,
  type Movement,
  type MovementSource,
  type ReconciliationResult,
  type ReconciliationRun,
  type RuleConfig,
  type SessionRecord,
} from "@fiscalbridge/financial-contracts";

export const ACCOUNT_SCOPE = "DEMO-ACC-001";
export const T0 = "2026-01-01T00:00:00.000Z";

/** Deterministic lowercase hex SHA-256 for a label. */
export const hashOf = (label: string): string => sha256Hex(label);

/** A Demo_Session ID satisfying `DemoSessionIdSchema` (22+ characters). */
export const sessionIdOf = (n: number): string => `test-session-${String(n).padStart(12, "0")}`;

/** A deterministic UUID v4-shaped Idempotency_Key. */
export const uuidOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function sessionRecord(sessionId: string, lastActivityAt = T0): SessionRecord {
  return { sessionId, createdAt: T0, lastActivityAt };
}

export function profile(source: MovementSource): ImportProfile {
  return {
    contractVersion: 1,
    name: `Test ${source} profile`,
    source,
    format: { delimiter: ",", decimal: ".", thousands: "", dateFormat: "YYYY-MM-DD" },
    layout: "Signed_Column",
    sign: { invertSign: false },
    mapping: { date: "date", amount: "amount", reference: "reference" },
    defaultCurrency: "USD",
    defaultAccountScopeId: ACCOUNT_SCOPE,
    zeroAmountPolicy: "reject",
  };
}

/** A movement; `minorUnits` may exceed 2^53. */
export function movement(source: MovementSource, row: number, minorUnits: bigint): Movement {
  const prefix = source === "bank" ? "BANK" : "LEDGER";
  const amountText = minorUnits.toString();
  return {
    movementId: `${prefix}-${String(row)}`,
    accountScopeId: ACCOUNT_SCOPE,
    date: "2026-01-15",
    signedAmount: { minorUnits, currency: "USD", scale: 2 },
    direction: minorUnits < 0n ? "Outflow" : "Inflow",
    originalAmountText: amountText,
    originalReference: `INV-${String(row)}`,
    normalizedReference: `INV${String(row)}`,
    description: "Synthetic payment",
    originalValues: { date: "2026-01-15", amount: amountText, reference: `INV-${String(row)}` },
    sourceRowNumber: row + 1,
  };
}

export function importResult(source: MovementSource, movementCount: number, fileLabel: string = source): ImportResult {
  const movements = Array.from({ length: movementCount }, (_, index) => movement(source, index + 1, BigInt(index + 1) * 100n));
  return {
    contractVersion: 1,
    profile: profile(source),
    accountScopeId: ACCOUNT_SCOPE,
    movements,
    rowErrors: [],
    warnings: [],
    totalRows: movementCount,
    acceptedRows: movementCount,
    rejectedRows: 0,
    fileContentHash: hashOf(`file:${fileLabel}`),
  };
}

export function importRecord(importId: string, result: ImportResult, profileLabel = "default"): ImportRecord {
  return { importId, createdAt: T0, profileFingerprint: hashOf(`profile:${profileLabel}`), importResult: result };
}

export const ruleConfig: RuleConfig = {
  contractVersion: 1,
  version: 1,
  enabledRules: ["R1_EXACT", "R2_REFERENCE", "R3_AMOUNT_DATE", "R4_AMOUNT_DIFFERENCE"],
  dateToleranceDays: 3,
  amountDifferenceLimit: { USD: 500n },
  r3AutoAccept: false,
  maxCandidatesPerMovement: 20,
  feeKeywords: ["FEE"],
  feeMaxAmount: { USD: 5000n },
  groupMatching: false,
};

export function reconciliationResult(status: "Pending_Review" | "Manually_Reconciled" = "Pending_Review"): ReconciliationResult {
  return {
    contractVersion: 1,
    engineVersion: 1,
    ruleConfigVersion: 1,
    matches: [
      {
        matchId: "MATCH-1",
        ruleId: "R3_AMOUNT_DATE",
        bankMovementId: "BANK-1",
        ledgerMovementId: "LEDGER-1",
        evidence: {
          ruleId: "R3_AMOUNT_DATE",
          ruleVersion: 1,
          movementIds: ["BANK-1", "LEDGER-1"],
          comparedFields: {},
          amountDifference: { minorUnits: 0n, currency: "USD", scale: 2 },
          dateDifferenceDays: 0,
          confidenceLevel: "Low",
        },
        confidenceLevel: "Low",
        status,
      },
    ],
    anomalies: [],
    movementStatus: { "BANK-1": status, "LEDGER-1": status },
    summaryByCurrency: {},
  };
}

export function run(runId: string, movementsPerSide = 1, runVersion = 0, createdAt = T0): ReconciliationRun {
  return {
    contractVersion: 1,
    runId,
    accountScopeId: ACCOUNT_SCOPE,
    bankImport: importResult("bank", movementsPerSide),
    ledgerImport: importResult("ledger", movementsPerSide),
    ruleConfig,
    engineVersion: 1,
    createdAt,
    runVersion,
    result: reconciliationResult(),
  };
}

export function auditRecord(recordId: string, action: AuditRecord["action"] = "create_run", outcomeCode = "OK"): AuditRecord {
  return { recordId, timestamp: T0, actor: hashOf("actor"), action, entityIds: [], outcomeCode };
}

export function createRunIdempotency(runId: string, key: string): IdempotencyRecord {
  return {
    scope: { operation: "create_run" },
    idempotencyKey: key,
    payloadHash: hashOf(`payload:${key}`),
    outcome: { runId, runVersion: 0, entityIds: [runId] },
    recordedAt: T0,
  };
}

export function decisionIdempotency(runId: string, key: string, runVersion: number): IdempotencyRecord {
  return {
    scope: { operation: "manual_decision", runId },
    idempotencyKey: key,
    payloadHash: hashOf(`payload:${key}`),
    outcome: { runId, runVersion, entityIds: ["MATCH-1"] },
    recordedAt: T0,
  };
}

export function decision(key: string, expectedRunVersion: number): ManualDecision {
  return {
    contractVersion: 1,
    kind: "approve",
    matchId: "MATCH-1",
    reason: "Amounts and dates verified",
    actor: hashOf("actor"),
    timestamp: T0,
    expectedRunVersion,
    idempotencyKey: key,
  };
}

export function explanationRecord(evidenceLabel: string, summary = "Deterministic summary"): ExplanationRecord {
  return {
    key: { evidenceHash: hashOf(`evidence:${evidenceLabel}`), provider: "deterministic", model: "none", promptVersion: "1" },
    explanation: {
      contractVersion: 1,
      anomalyType: "Unmatched_Bank_Movement",
      source: "Deterministic",
      summary,
      verifiedFacts: [],
      hypotheses: [],
      recommendations: ["check_missing_ledger_entry"],
      uncertainty: "Low",
      citedMovementIds: ["BANK-1"],
    },
    createdAt: T0,
  };
}
