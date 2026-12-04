import "server-only";

import { getAppContainer } from "../composition";
import { getPageSessionId } from "../http/page-session";

/*
 * Run lookup for server components (Requirement 11.5). Screens that show a
 * Reconciliation_Run call `getCurrentRun()` and render `RunEmptyState` when
 * `latestRunId` is null. A page request without a session (the proxy could
 * not create one at Max_Active_Sessions) also gets the empty state.
 */

export interface CurrentRun {
  /** Demo_Session ID of the request; never render or log it. */
  readonly sessionId: string | undefined;
  /** Most recently created run of the session, or null. */
  readonly latestRunId: string | null;
}

export async function getCurrentRun(): Promise<CurrentRun> {
  const sessionId = await getPageSessionId();
  if (sessionId === undefined) return { sessionId, latestRunId: null };
  const listed = await getAppContainer().useCases.listRuns({ sessionId });
  return { sessionId, latestRunId: listed.ok ? listed.value.latestRunId : null };
}
