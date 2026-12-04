// HTTP_API route (design §9). Handler logic: src/server/api/demo.ts.
import { postDemo } from "../../../server/api/demo";
import { withApi } from "../../../server/http/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stores imports and a run: the only routes that create a Demo_Session (with POST /api/imports).
export const POST = withApi(postDemo, { session: "create" });
