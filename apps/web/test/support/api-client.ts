import { SESSION_COOKIE_NAME } from "../../src/server/http/constants";

/*
 * A browser-like caller of the exported route handlers (`app/api/**\/route.ts`)
 * for HTTP_API tests: keeps its own session cookie, sends JSON or raw bodies,
 * and passes the route segment parameters the way Next.js 16 does (a promise).
 */

/** Any exported route handler (`Promise<never>` accepts every route's params type). */
export type RouteHandler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
export type RouteParams = Readonly<Record<string, string | readonly string[]>>;

export interface CallOptions {
  readonly method?: string;
  readonly params?: RouteParams;
  readonly json?: unknown;
  readonly body?: BodyInit;
  readonly headers?: Readonly<Record<string, string>>;
}

export class ApiClient {
  sessionId: string | undefined;

  async call(handler: RouteHandler, url: string, options: CallOptions = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    if (this.sessionId !== undefined) headers.set("cookie", `${SESSION_COOKIE_NAME}=${this.sessionId}`);
    let body = options.body;
    if (options.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.json);
    }
    const request = new Request(`http://localhost${url}`, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const response = await handler(request, { params: Promise.resolve(options.params ?? {}) as Promise<never> });
    for (const cookie of response.headers.getSetCookie()) {
      const match = new RegExp(`^${SESSION_COOKIE_NAME}=([^;]*)`).exec(cookie);
      if (match !== null) this.sessionId = match[1] === "" ? undefined : match[1];
    }
    return response;
  }
}

/** A multipart form with text fields and an optional CSV file part. */
export function csvForm(fields: Readonly<Record<string, string>>, file?: { readonly bytes: Uint8Array<ArrayBuffer>; readonly type?: string }): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (file !== undefined) form.append("file", new File([file.bytes], "upload.csv", { type: file.type ?? "text/csv" }));
  return form;
}

/** A deterministic Idempotency_Key (UUID v4 shape). */
export function idempotencyKey(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}
