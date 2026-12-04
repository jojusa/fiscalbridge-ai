import { notFoundResponse } from "../../../server/http/errors";
import { withApi } from "../../../server/http/handler";

/*
 * Fallback for every `/api/…` path without its own route handler: the uniform
 * JSON 404 of Requirement 14.3 instead of the HTML not-found page. Specific
 * route handlers always take precedence over this catch-all segment. The
 * request still counts against the session's rate limit.
 */
const notFound = withApi<{ path: string[] }>(() => Promise.resolve(notFoundResponse()));

export const GET = notFound;
export const HEAD = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
