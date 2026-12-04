import {
  err,
  ok,
  type Match,
  type MatchStatus,
  type Movement,
  type ReconciliationResult,
  type Result,
} from "@fiscalbridge/financial-contracts";
import { computeSummary, deriveMovementStatus } from "./status.js";

/*
 * Pure Match_Status transition module (Requirements 8.2–8.9, 9.3, 9.7).
 *
 * Allowed transitions (Req 8.2), and nothing else (Req 8.3):
 *   Pending_Review      → Manually_Reconciled  (approve)
 *   Pending_Review      → Rejected             (reject)
 *   Auto_Reconciled     → Reversed             (reverse)
 *   Manually_Reconciled → Reversed             (reverse)
 *   Pending_Review      → Superseded           (system, when a sibling is approved, Req 8.5)
 *   Superseded          → Pending_Review       (system, when the superseding Match is reversed, Req 8.9)
 * Rejected and Reversed are terminal.
 *
 * The module changes Match_Status values, `supersededBy`, Movement_Status and
 * the summary only. It never changes an amount, an Evidence record or an
 * Anomaly, never deletes a Match and never creates a movement (Req 8.8, 9.3).
 * Idempotency keys, Run_Version, reasons and Manual_Decision records belong to
 * the Application_Layer.
 */

/** Manual_Decision kinds handled by `applyDecision`. `pair` (P1) is not one of them. */
export type TransitionDecisionKind = "approve" | "reject" | "reverse";

/** The decision to apply to one Match. */
export interface TransitionDecision {
  readonly kind: TransitionDecisionKind;
  readonly matchId: string;
}

/** The movements of the Run_Scope that produced the Reconciliation_Result. */
export interface RunMovements {
  readonly bank: readonly Movement[];
  readonly ledger: readonly Movement[];
}

/**
 * Error codes of `applyDecision`. On any error the input is left unchanged and
 * no result is returned.
 *  - `MATCH_NOT_FOUND`: no Match with the given ID (Req 9.7).
 *  - `INVALID_TRANSITION`: the decision kind is not approve, reject or reverse,
 *    or the Match's current status does not allow it (Req 8.3).
 *  - `MOVEMENT_ALREADY_RECONCILED`: approving would place a movement in a
 *    second Auto_Reconciled or Manually_Reconciled Match (Req 8.4).
 *  - `MOVEMENTS_MISMATCH`: the given movements are not exactly the movements of
 *    the result (Movement_IDs differ, repeat, or a Match references a movement
 *    on the wrong side, or one currency has two Scales), so totals could not be
 *    recomputed correctly.
 */
export type TransitionErrorCode =
  | "MATCH_NOT_FOUND"
  | "INVALID_TRANSITION"
  | "MOVEMENT_ALREADY_RECONCILED"
  | "MOVEMENTS_MISMATCH";

/** Why a Match changed status. */
export type MatchTransitionCause = "decision" | "supersede" | "restore";

/** One Match_Status change made by `applyDecision`, for audit and display. */
export interface MatchTransition {
  readonly matchId: string;
  readonly from: MatchStatus;
  readonly to: MatchStatus;
  readonly cause: MatchTransitionCause;
}

/** Successful outcome of `applyDecision`. */
export interface DecisionOutcome {
  /** The new Reconciliation_Result with the decision applied. */
  readonly result: ReconciliationResult;
  /** Every Match_Status change, ordered by Match ID. Exactly one has cause `decision`. */
  readonly transitions: readonly MatchTransition[];
}

const DECISION_TARGET: Readonly<Record<TransitionDecisionKind, MatchStatus>> = Object.freeze({
  approve: "Manually_Reconciled",
  reject: "Rejected",
  reverse: "Reversed",
});

const DECISION_SOURCES: Readonly<Record<TransitionDecisionKind, readonly MatchStatus[]>> = Object.freeze({
  approve: ["Pending_Review"],
  reject: ["Pending_Review"],
  reverse: ["Auto_Reconciled", "Manually_Reconciled"],
});

function isDecisionKind(kind: unknown): kind is TransitionDecisionKind {
  return kind === "approve" || kind === "reject" || kind === "reverse";
}

function isReconciledStatus(status: MatchStatus): boolean {
  return status === "Auto_Reconciled" || status === "Manually_Reconciled";
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sharesMovement(a: Match, b: Match): boolean {
  return a.bankMovementId === b.bankMovementId || a.ledgerMovementId === b.ledgerMovementId;
}

/** A copy of `match` with a new status; `supersededBy` is set only when given. */
function withStatus(match: Match, status: MatchStatus, supersededBy?: string): Match {
  const next: Match = {
    matchId: match.matchId,
    ruleId: match.ruleId,
    bankMovementId: match.bankMovementId,
    ledgerMovementId: match.ledgerMovementId,
    evidence: match.evidence,
    confidenceLevel: match.confidenceLevel,
    status,
  };
  if (supersededBy !== undefined) next.supersededBy = supersededBy;
  return next;
}

function movementsConsistent(result: ReconciliationResult, movements: RunMovements): boolean {
  const bankIds = new Set(movements.bank.map((m) => m.movementId));
  const ledgerIds = new Set(movements.ledger.map((m) => m.movementId));
  if (bankIds.size !== movements.bank.length || ledgerIds.size !== movements.ledger.length) return false;
  for (const id of bankIds) if (ledgerIds.has(id)) return false;
  const statusIds = Object.keys(result.movementStatus);
  if (statusIds.length !== bankIds.size + ledgerIds.size) return false;
  for (const id of statusIds) if (!bankIds.has(id) && !ledgerIds.has(id)) return false;
  return result.matches.every((m) => bankIds.has(m.bankMovementId) && ledgerIds.has(m.ledgerMovementId));
}

/**
 * Applies one approve, reject or reverse decision to a Reconciliation_Result.
 *
 * Checks, in order, each returning its code with no state change:
 * `MOVEMENTS_MISMATCH`, `MATCH_NOT_FOUND`, `INVALID_TRANSITION`, and for approve
 * `MOVEMENT_ALREADY_RECONCILED`.
 *
 * Effects:
 *  - approve: Pending_Review → Manually_Reconciled. Every other Pending_Review
 *    Match sharing a movement with it becomes Superseded with `supersededBy`
 *    set to the approved Match ID (Req 8.5). Amounts and Amount_Difference stay
 *    unchanged and no adjusting movement is created (Req 9.3).
 *  - reject: Pending_Review → Rejected. No other Match changes.
 *  - reverse: Auto_Reconciled or Manually_Reconciled → Reversed. The Match and
 *    its Evidence are kept (Req 8.8). Every Match with status Superseded and
 *    `supersededBy` equal to the reversed Match ID whose two movements belong to
 *    no other Auto_Reconciled or Manually_Reconciled Match returns to
 *    Pending_Review and loses `supersededBy` (Req 8.9). A superseded Match that
 *    is still blocked keeps status Superseded and its `supersededBy`.
 *
 * Movement_Status of every movement and the per-currency summary are then
 * recomputed with `deriveMovementStatus` and `computeSummary` (Req 8.6), so a
 * movement freed by a Reversal becomes Pending_Review or Unmatched. Anomalies,
 * versions and Evidence are carried over unchanged.
 *
 * Pure and deterministic: the input is never mutated, Matches are returned
 * sorted by Match ID, and unchanged Matches and Anomalies are shared by
 * reference with the input.
 */
export function applyDecision(
  result: ReconciliationResult,
  decision: TransitionDecision,
  movements: RunMovements,
): Result<DecisionOutcome, TransitionErrorCode> {
  if (!movementsConsistent(result, movements)) return err("MOVEMENTS_MISMATCH");

  const target = result.matches.find((m) => m.matchId === decision.matchId);
  if (target === undefined) return err("MATCH_NOT_FOUND");

  const kind: unknown = decision.kind;
  if (!isDecisionKind(kind)) return err("INVALID_TRANSITION");
  if (!DECISION_SOURCES[kind].includes(target.status)) return err("INVALID_TRANSITION");

  if (kind === "approve") {
    const conflict = result.matches.some(
      (m) => m.matchId !== target.matchId && isReconciledStatus(m.status) && sharesMovement(m, target),
    );
    if (conflict) return err("MOVEMENT_ALREADY_RECONCILED");
  }

  const transitions: MatchTransition[] = [];
  const replaced = new Map<string, Match>();
  const change = (match: Match, to: MatchStatus, cause: MatchTransitionCause, supersededBy?: string): void => {
    replaced.set(match.matchId, withStatus(match, to, supersededBy));
    transitions.push({ matchId: match.matchId, from: match.status, to, cause });
  };

  change(target, DECISION_TARGET[kind], "decision");

  if (kind === "approve") {
    for (const m of result.matches) {
      if (m.matchId !== target.matchId && m.status === "Pending_Review" && sharesMovement(m, target)) {
        change(m, "Superseded", "supersede", target.matchId);
      }
    }
  } else if (kind === "reverse") {
    // Movements still held by a reconciled Match once `target` is Reversed.
    const held = new Set<string>();
    for (const m of result.matches) {
      if (m.matchId !== target.matchId && isReconciledStatus(m.status)) {
        held.add(m.bankMovementId);
        held.add(m.ledgerMovementId);
      }
    }
    for (const m of result.matches) {
      if (
        m.status === "Superseded" &&
        m.supersededBy === target.matchId &&
        !held.has(m.bankMovementId) &&
        !held.has(m.ledgerMovementId)
      ) {
        change(m, "Pending_Review", "restore");
      }
    }
  }

  const matches = result.matches
    .map((m) => replaced.get(m.matchId) ?? m)
    .sort((a, b) => compareCodeUnits(a.matchId, b.matchId));
  const movementStatus = deriveMovementStatus(Object.keys(result.movementStatus), matches);
  const summary = computeSummary(movements.bank, movements.ledger, movementStatus, result.anomalies);
  if (!summary.ok) return err("MOVEMENTS_MISMATCH");

  return ok({
    result: {
      contractVersion: result.contractVersion,
      engineVersion: result.engineVersion,
      ruleConfigVersion: result.ruleConfigVersion,
      matches,
      anomalies: result.anomalies,
      movementStatus,
      summaryByCurrency: summary.value,
    },
    transitions: transitions.sort((a, b) => compareCodeUnits(a.matchId, b.matchId)),
  });
}
