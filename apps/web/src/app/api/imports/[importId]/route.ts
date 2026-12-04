// HTTP_API route (design §9). Handler logic: src/server/api/imports.ts.
import { getImport } from "../../../../server/api/imports";
import { withApi } from "../../../../server/http/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ importId: string }>(getImport);
