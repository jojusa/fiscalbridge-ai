import { readFileSync } from "node:fs";
import type { DemoManifest, DemoMoney, DemoMovement, DemoMovementRef, DemoSource } from "../../../../scripts/demo-generator/demo-data.mjs";

/*
 * Test oracle of the main-flow E2E test (Requirement 18.5): the export CSV the
 * app must produce for the instant demo after a sequence of manual decisions,
 * derived only from the Expected_Results_Manifest and the decision rules of
 * the requirements, never from the app's own code:
 *
 *   - Match_Status transitions (Requirement 8.2): approve Pending_Review →
 *     Manually_Reconciled and supersede every other Pending_Review Match that
 *     shares a movement (8.5); reject Pending_Review → Rejected; reverse
 *     Auto_Reconciled / Manually_Reconciled → Reversed and restore the Matches
 *     it superseded whose movements are free (8.9).
 *   - Movement_Status (Requirement 6.11): Auto_Reconciled or
 *     Manually_Reconciled from such a Match, else Pending_Review from a
 *     Pending_Review Match, else Unmatched.
 *   - Export columns (Requirement 13.1, 13.3, design of `exportCsv`): one row
 *     per accepted movement, bank rows then ledger rows by row number; text
 *     cells starting with = + - @ tab CR get a leading `'`; amounts are exact
 *     decimal strings from Minor_Units; per-movement Match columns describe the
 *     Match chosen by status rank (Auto_Reconciled, Manually_Reconciled,
 *     Pending_Review, Reversed, Superseded, Rejected), ties to the smaller
 *     Match ID; `anomaly_types` sorted and joined with `;`;
 *     `latest_manual_decision` the kind of the latest decision on any Match of
 *     the movement.
 *
 * Match IDs and Movement_IDs are content hashes the manifest does not list;
 * the test reads them from the app (movement and match list API) and maps them
 * to manifest entries by source + External_ID and by rule + movement pair.
 */

export const MANIFEST: DemoManifest = JSON.parse(
  readFileSync(new URL("../../../../fixtures/demo/expected-results-manifest.json", import.meta.url), "utf8"),
) as DemoManifest;

/** Requirement 13.1 column order. */
export const EXPECTED_EXPORT_COLUMNS = [
  "source",
  "movement_id",
  "external_id",
  "account_scope_id",
  "date",
  "original_amount_text",
  "normalized_amount",
  "direction",
  "currency",
  "original_reference",
  "normalized_reference",
  "description",
  "movement_status",
  "match_id",
  "match_status",
  "counterpart_movement_id",
  "rule_id",
  "amount_difference",
  "anomaly_types",
  "latest_manual_decision",
] as const;

export type MatchStatus = "Auto_Reconciled" | "Pending_Review" | "Manually_Reconciled" | "Rejected" | "Superseded" | "Reversed";
export type DecisionKind = "approve" | "reject" | "reverse";

export function refKey(ref: DemoMovementRef): string {
  return `${ref.source}:${String(ref.rowNumber)}`;
}

/** A manifest Match with the Match ID the app assigned. */
export interface ModelMatch {
  readonly matchId: string;
  readonly ruleId: string;
  status: MatchStatus;
  supersededBy?: string;
  readonly bank: string;
  readonly ledger: string;
  readonly amountDifference: DemoMoney;
}

export interface ModelDecision {
  readonly kind: DecisionKind;
  readonly matchId: string;
}

const STATUS_RANK: Readonly<Record<MatchStatus, number>> = {
  Auto_Reconciled: 0,
  Manually_Reconciled: 1,
  Pending_Review: 2,
  Reversed: 3,
  Superseded: 4,
  Rejected: 5,
};

const RECONCILED: ReadonlySet<MatchStatus> = new Set(["Auto_Reconciled", "Manually_Reconciled"]);

function sharesMovement(a: ModelMatch, b: ModelMatch): boolean {
  return a.bank === b.bank || a.ledger === b.ledger;
}

/** Applies the decisions in order to copies of `matches`; throws on a transition Requirement 8.2 forbids. */
export function applyDecisions(matches: readonly ModelMatch[], decisions: readonly ModelDecision[]): ModelMatch[] {
  const state = matches.map((match) => ({ ...match }));
  const byId = new Map(state.map((match) => [match.matchId, match]));
  for (const decision of decisions) {
    const target = byId.get(decision.matchId);
    if (target === undefined) throw new Error(`model: unknown match ${decision.matchId}`);
    if (decision.kind === "approve" || decision.kind === "reject") {
      if (target.status !== "Pending_Review") throw new Error(`model: cannot ${decision.kind} a ${target.status} match`);
      if (decision.kind === "reject") {
        target.status = "Rejected";
        continue;
      }
      const conflict = state.some((other) => other !== target && RECONCILED.has(other.status) && sharesMovement(other, target));
      if (conflict) throw new Error("model: MOVEMENT_ALREADY_RECONCILED");
      target.status = "Manually_Reconciled";
      for (const other of state) {
        if (other !== target && other.status === "Pending_Review" && sharesMovement(other, target)) {
          other.status = "Superseded";
          other.supersededBy = target.matchId;
        }
      }
      continue;
    }
    if (!RECONCILED.has(target.status)) throw new Error(`model: cannot reverse a ${target.status} match`);
    target.status = "Reversed";
    for (const other of state) {
      if (other.status !== "Superseded" || other.supersededBy !== target.matchId) continue;
      const taken = state.some(
        (third) => third !== other && RECONCILED.has(third.status) && (third.bank === other.bank || third.ledger === other.ledger),
      );
      if (!taken) {
        other.status = "Pending_Review";
        delete other.supersededBy;
      }
    }
  }
  return state;
}

export function movementStatusOf(ref: string, matches: readonly ModelMatch[]): string {
  const involved = matches.filter((match) => match.bank === ref || match.ledger === ref);
  if (involved.some((match) => match.status === "Auto_Reconciled")) return "Auto_Reconciled";
  if (involved.some((match) => match.status === "Manually_Reconciled")) return "Manually_Reconciled";
  if (involved.some((match) => match.status === "Pending_Review")) return "Pending_Review";
  return "Unmatched";
}

/** Exact decimal text of Minor_Units at a Scale (bigint only, never `number`). */
export function formatMinorUnits(money: DemoMoney): string {
  const value = BigInt(money.minorUnits);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(money.scale + 1, "0");
  const integer = money.scale === 0 ? digits : digits.slice(0, digits.length - money.scale);
  const fraction = money.scale === 0 ? "" : `.${digits.slice(digits.length - money.scale)}`;
  return `${negative ? "-" : ""}${integer}${fraction}`;
}

const FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r"]);

/** Requirement 13.3 prefix of an exported text cell. */
export function neutralized(value: string): string {
  return value !== "" && FORMULA_TRIGGERS.has(value.charAt(0)) ? `'${value}` : value;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface ExpectedExportInput {
  /** Movement_ID by manifest movement key (`source:rowNumber`). */
  readonly movementIds: ReadonlyMap<string, string>;
  /** Matches after the decisions (`applyDecisions`). */
  readonly matches: readonly ModelMatch[];
  readonly decisions: readonly ModelDecision[];
}

/** Expected export rows, in export order, keyed by column. */
export function expectedExportRows(input: ExpectedExportInput): Record<string, string>[] {
  const { movementIds, matches, decisions } = input;
  const idOf = (key: string): string => {
    const id = movementIds.get(key);
    if (id === undefined) throw new Error(`model: no Movement_ID for ${key}`);
    return id;
  };
  const anomalyTypes = new Map<string, Set<string>>();
  for (const anomaly of MANIFEST.anomalies) {
    for (const ref of anomaly.movements) {
      const key = refKey(ref);
      const types = anomalyTypes.get(key) ?? new Set<string>();
      types.add(anomaly.type);
      anomalyTypes.set(key, types);
    }
  }
  const latestDecision = new Map<string, DecisionKind>();
  for (const decision of decisions) {
    const match = matches.find((candidate) => candidate.matchId === decision.matchId);
    if (match === undefined) throw new Error(`model: unknown match ${decision.matchId}`);
    latestDecision.set(match.bank, decision.kind);
    latestDecision.set(match.ledger, decision.kind);
  }

  const sourceOrder: Readonly<Record<DemoSource, number>> = { bank: 0, ledger: 1 };
  const movements = [...MANIFEST.movements].sort((a, b) => sourceOrder[a.source] - sourceOrder[b.source] || a.rowNumber - b.rowNumber);
  return movements.map((movement: DemoMovement) => {
    const key = refKey(movement);
    const primary = matches
      .filter((match) => match.bank === key || match.ledger === key)
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || compareText(a.matchId, b.matchId))[0];
    const counterpart = primary === undefined ? "" : idOf(movement.source === "bank" ? primary.ledger : primary.bank);
    return {
      source: movement.source,
      movement_id: idOf(key),
      external_id: neutralized(movement.externalId),
      account_scope_id: neutralized(MANIFEST.files[movement.source].accountScopeId),
      date: movement.date,
      original_amount_text: neutralized(movement.originalAmountText),
      normalized_amount: formatMinorUnits(movement.signedAmount),
      direction: movement.direction,
      currency: movement.signedAmount.currency,
      original_reference: neutralized(movement.originalReference),
      normalized_reference: neutralized(movement.normalizedReference),
      description: neutralized(movement.description),
      movement_status: movementStatusOf(key, matches),
      match_id: primary?.matchId ?? "",
      match_status: primary?.status ?? "",
      counterpart_movement_id: counterpart,
      rule_id: primary?.ruleId ?? "",
      amount_difference: primary === undefined ? "" : formatMinorUnits(primary.amountDifference),
      anomaly_types: [...(anomalyTypes.get(key) ?? [])].sort(compareText).join(";"),
      latest_manual_decision: latestDecision.get(key) ?? "",
    };
  });
}
