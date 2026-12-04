// HTTP_API route (design §9). Handler logic: src/server/api/imports.ts.
import { postImport } from "../../../server/api/imports";
import { withApi } from "../../../server/http/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stores an import: creates the Demo_Session when the request has none.
export const POST = withApi(postImport, { session: "create" });
