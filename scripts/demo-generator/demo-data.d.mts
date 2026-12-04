// Type declarations for demo-data.mjs, so TypeScript tests can import the
// plain-JavaScript Demo_Generator without `allowJs`. Keep in sync with
// demo-data.mjs; the manifest conformance test fails when the shapes drift.

export type DemoSource = "bank" | "ledger";

/** A movement of the generated files: source and 1-based record number (header = row 1). */
export interface DemoMovementRef {
  readonly source: DemoSource;
  readonly rowNumber: number;
}

/** Money as written in the manifest: Minor_Units as a base-10 string. */
export interface DemoMoney {
  readonly minorUnits: string;
  readonly currency: string;
  readonly scale: number;
}

export interface DemoRowError {
  readonly source: DemoSource;
  readonly rowNumber: number;
  readonly caseId: string;
  readonly code: string;
  /** Absent for row-level errors such as COLUMN_COUNT_MISMATCH. */
  readonly column?: string;
  readonly originalValue?: string;
}

export interface DemoImportWarning {
  readonly source: DemoSource;
  readonly code: "DUPLICATE_ROW";
  readonly rowNumbers: readonly number[];
}

export interface DemoMovement extends DemoMovementRef {
  readonly caseId: string;
  readonly externalId: string;
  readonly date: string;
  readonly signedAmount: DemoMoney;
  readonly direction: "Inflow" | "Outflow";
  readonly originalAmountText: string;
  readonly originalReference: string;
  readonly normalizedReference: string;
  readonly description: string;
  readonly movementStatus: "Auto_Reconciled" | "Pending_Review" | "Unmatched";
}

export interface DemoMatch {
  readonly caseId: string;
  readonly ruleId: string;
  readonly status: string;
  readonly confidenceLevel: string;
  readonly bank: DemoMovementRef;
  readonly ledger: DemoMovementRef;
  readonly amountDifference: DemoMoney;
  readonly dateDifferenceDays: number;
  /** Present for rules that compare references (R1, R2, R4). */
  readonly referenceMatchKind?: "Exact" | "Normalized";
}

export interface DemoAnomaly {
  readonly caseId: string;
  readonly type: string;
  readonly movements: readonly DemoMovementRef[];
}

export interface DemoFileSummary {
  readonly fileName: string;
  readonly source: DemoSource;
  readonly importProfile: string;
  readonly amountLayout: "Signed_Column" | "Debit_Credit_Columns";
  readonly signConvention: { readonly invertSign?: boolean; readonly inflowColumn?: "debit" | "credit" };
  readonly formatProfile: {
    readonly delimiter: ",";
    readonly decimal: ".";
    readonly thousands: "";
    readonly dateFormat: "YYYY-MM-DD";
  };
  readonly defaultCurrency: string;
  readonly accountScopeId: string;
  readonly header: readonly string[];
  readonly expectedColumnMapping: Readonly<Record<string, string>>;
  readonly totalRows: number;
  readonly acceptedRows: number;
  readonly rejectedRows: number;
}

export interface DemoCounts {
  readonly matchesByRule: Readonly<Record<string, number>>;
  readonly matchesByStatus: Readonly<Record<string, number>>;
  readonly anomaliesByType: Readonly<Record<string, number>>;
  readonly movementStatusBySource: Readonly<Record<DemoSource, Readonly<Record<string, number>>>>;
  readonly rowErrorsByCode: Readonly<Record<string, number>>;
  readonly validationErrorRows: number;
}

export interface DemoManifest {
  readonly manifestVersion: number;
  readonly generator: { readonly name: string; readonly version: number; readonly seed: number; readonly prng: string };
  readonly notice: string;
  readonly company: {
    readonly name: string;
    readonly taxId: string;
    readonly bankName: string;
    readonly bankAccountNumber: string;
    readonly accountScopeId: string;
    readonly currency: string;
    readonly statementPeriod: { readonly from: string; readonly to: string };
  };
  readonly ruleConfig: "DEFAULT_RULE_CONFIG";
  readonly movementIdentification: string;
  readonly files: Readonly<Record<DemoSource, DemoFileSummary>>;
  readonly cases: readonly { readonly caseId: string; readonly title: string }[];
  readonly rowErrors: readonly DemoRowError[];
  readonly importWarnings: readonly DemoImportWarning[];
  readonly movements: readonly DemoMovement[];
  readonly matches: readonly DemoMatch[];
  readonly anomalies: readonly DemoAnomaly[];
  readonly counts: DemoCounts;
}

export interface DemoOutput {
  readonly bankCsv: string;
  readonly ledgerCsv: string;
  readonly manifestJson: string;
  readonly manifest: DemoManifest;
}

export declare const DEFAULT_SEED: number;
export declare const GENERATOR_VERSION: number;
export declare const MANIFEST_VERSION: number;
export declare const BANK_FILE_NAME: string;
export declare const LEDGER_FILE_NAME: string;
export declare const MANIFEST_FILE_NAME: string;
export declare const BANK_HEADER: readonly string[];
export declare const LEDGER_HEADER: readonly string[];

/** Rule_Config values the generated cases are built against (compared with DEFAULT_RULE_CONFIG by the conformance test). */
export declare const RULE_CONFIG_ASSUMPTIONS: {
  readonly feeKeywords: readonly string[];
  readonly dateToleranceDays: number;
  readonly r3AutoAccept: boolean;
  readonly amountDifferenceLimit: Readonly<Record<string, bigint>>;
  readonly feeMaxAmount: Readonly<Record<string, bigint>>;
};

/** Pure: the same seed (integer 0..2^32-1) always returns byte-identical strings. */
export declare function generateDemo(seed?: number): DemoOutput;
