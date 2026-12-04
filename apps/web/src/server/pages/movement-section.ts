import "server-only";

import type { MovementStatus } from "@fiscalbridge/financial-contracts";
import {
  MovementQuerySchema,
  PendingMovementQuerySchema,
  type MovementQuery,
  type MovementSortField,
  type MovementTableView,
  type PendingMovementQuery,
  type PendingMovementsView,
  type SortDirection,
} from "@fiscalbridge/reconciliation-application";
import type { MovementSectionProps } from "../../components/results/movement-section";
import { MOVEMENT_FIELDS, PENDING_MOVEMENT_FIELDS, parseTableQuery, type RawSearchParams } from "../../forms/table-query";
import { getAppContainer } from "../composition";

/*
 * Movement table data for the result screens (Requirement 11.6). The URL
 * parameters are validated with the Application_Layer schema; valid queries
 * go to `listMovements` / `listPendingMovements`, invalid ones become inline
 * issues. A use case error other than a bad query (the run vanished between
 * the run lookup and the query, for example after "Delete my data") returns
 * `undefined`, and the screen shows its empty state.
 */

type SectionResult = MovementSectionProps["result"];

export interface RunScope {
  readonly sessionId: string;
  readonly runId: string;
}

/** Movement table of the dashboard (all statuses) or the reconciled screen (`allowedStatuses`). */
export async function loadMovementSection(
  scope: RunScope,
  raw: RawSearchParams,
  allowedStatuses?: readonly MovementStatus[],
): Promise<SectionResult | undefined> {
  const query = parseTableQuery(MovementQuerySchema, raw, MOVEMENT_FIELDS);
  if (!query.ok) return { ok: false, issues: query.issues };
  let input: MovementQuery = query.input;
  if (allowedStatuses !== undefined) {
    // The screen lists only these statuses; a URL status outside them is ignored.
    const chosen = (query.parsed.statuses ?? []).filter((status) => allowedStatuses.includes(status));
    input = { ...input, statuses: chosen.length === 0 ? [...allowedStatuses] : chosen };
  }
  const listed = await getAppContainer().useCases.listMovements({ ...scope, query: input });
  return listed.ok ? sectionOf(listed.value, query.parsed) : undefined;
}

/** Pending movements and the Reversal history (Requirement 8.10). */
export async function loadPendingSection(
  scope: RunScope,
  raw: RawSearchParams,
): Promise<
  | { readonly ok: true; readonly section: SectionResult; readonly view: PendingMovementsView }
  | { readonly ok: false; readonly section: SectionResult }
  | undefined
> {
  const query = parseTableQuery(PendingMovementQuerySchema, raw, PENDING_MOVEMENT_FIELDS);
  if (!query.ok) return { ok: false, section: { ok: false, issues: query.issues } };
  const input: PendingMovementQuery = query.input;
  const listed = await getAppContainer().useCases.listPendingMovements({ ...scope, query: input });
  return listed.ok ? { ok: true, section: sectionOf(listed.value, query.parsed), view: listed.value } : undefined;
}

function sectionOf(
  view: MovementTableView | PendingMovementsView,
  parsed: { readonly sortBy: MovementSortField; readonly sortDirection: SortDirection },
): SectionResult {
  return { ok: true, page: view.page, sortBy: parsed.sortBy, sortDirection: parsed.sortDirection };
}
