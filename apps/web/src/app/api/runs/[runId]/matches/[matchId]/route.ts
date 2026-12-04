// HTTP_API route (design §9). Handler logic: src/server/api/runs.ts.
import { getRunMatch } from "../../../../../../server/api/runs";
import { withApi } from "../../../../../../server/http/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ runId: string; matchId: string }>(getRunMatch);
