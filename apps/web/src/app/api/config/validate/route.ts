// HTTP_API route (design §9). Handler logic: src/server/api/config.ts.
import { postConfigValidate } from "../../../../server/api/config";
import { withApi } from "../../../../server/http/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi(postConfigValidate);
