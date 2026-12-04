// URL contracts of the match detail and manual review screens.
//
//   /matches/{matchId}                         match detail in the session's latest run
//   /matches/{matchId}?anomaly={anomalyId}     same, with that anomaly preselected in the
//                                              explanation panel (the anomaly involves a
//                                              movement of the match)
//   /review?view={pending|reconciled}&match={matchId}#decision
//                                              manual review with that match selected;
//                                              `view` picks the list (pending review, or
//                                              reconciled matches that can be reversed)
//
// IDs are path / query encoded; they come from use case views, never from
// free text. The `#explanation` fragment targets the explanation panel and
// `#decision` the decision form.

export type ReviewView = "pending" | "reconciled";

export const REVIEW_VIEWS: readonly ReviewView[] = ["pending", "reconciled"];

export function matchHref(matchId: string): string {
  return `/matches/${encodeURIComponent(matchId)}`;
}

export function explainHref(matchId: string, anomalyId: string): string {
  return `${matchHref(matchId)}?${new URLSearchParams({ anomaly: anomalyId }).toString()}#explanation`;
}

export function reviewHref(view: ReviewView, matchId?: string): string {
  const search = new URLSearchParams({ view });
  if (matchId === undefined) return `/review?${search.toString()}`;
  search.set("match", matchId);
  return `/review?${search.toString()}#decision`;
}

/** Same-origin download path of a run export. */
export function exportHref(runId: string, format: "csv" | "json"): string {
  return `/api/runs/${encodeURIComponent(runId)}/export?${new URLSearchParams({ format }).toString()}`;
}

/** A path parameter as an identifier: Next.js may pass it still percent-encoded; identifiers never contain `%`. */
export function decodePathParam(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
