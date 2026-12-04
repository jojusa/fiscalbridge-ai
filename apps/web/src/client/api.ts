/*
 * Same-origin HTTP_API calls from client components (CSP `connect-src 'self'`).
 *
 * Every call resolves to an `ApiOutcome`: the parsed JSON body on 2xx, or the
 * error envelope `{ error: { code, message, issues? } }` of the API (see
 * API.md). A network failure or an unreadable body becomes the client-side
 * codes NETWORK_ERROR or RESPONSE_INVALID. Nothing here throws.
 */

export interface ApiIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface ApiFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly issues: readonly ApiIssue[];
}

export type ApiOutcome<T> = { readonly ok: true; readonly status: number; readonly body: T } | { readonly ok: false; readonly error: ApiFailure };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readIssues(value: unknown): ApiIssue[] {
  if (!Array.isArray(value)) return [];
  const issues: ApiIssue[] = [];
  for (const item of value) {
    if (isRecord(item) && typeof item.path === "string" && typeof item.code === "string" && typeof item.message === "string") {
      issues.push({ path: item.path, code: item.code, message: item.message });
    }
  }
  return issues;
}

/** The API error envelope of a non-2xx body, or RESPONSE_INVALID when the body has another shape. */
export function readApiFailure(status: number, body: unknown): ApiFailure {
  const error = isRecord(body) ? body.error : undefined;
  if (isRecord(error) && typeof error.code === "string") {
    return {
      status,
      code: error.code,
      message: typeof error.message === "string" ? error.message : "",
      issues: readIssues(error.issues),
    };
  }
  return { status, code: "RESPONSE_INVALID", message: "", issues: [] };
}

/** A client-side failure (no usable response). */
export function clientFailure(code: "NETWORK_ERROR" | "RESPONSE_INVALID"): ApiFailure {
  return { status: 0, code, message: "", issues: [] };
}

/** Sends `init` to the same-origin `path` and reads the JSON answer. `T` is the expected 2xx body shape; callers validate it. */
export async function callApi<T>(path: string, init: RequestInit): Promise<ApiOutcome<T>> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, error: clientFailure("NETWORK_ERROR") };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, error: response.ok ? clientFailure("RESPONSE_INVALID") : readApiFailure(response.status, undefined) };
  }
  if (!response.ok) return { ok: false, error: readApiFailure(response.status, body) };
  return { ok: true, status: response.status, body: body as T };
}

/** POST with a JSON body. */
export function postJson<T>(path: string, payload: unknown): Promise<ApiOutcome<T>> {
  return callApi<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
}

/** POST with a multipart form body (the browser sets the boundary). */
export function postForm<T>(path: string, form: FormData): Promise<ApiOutcome<T>> {
  return callApi<T>(path, { method: "POST", body: form });
}

/**
 * A random UUIDv4 for an Idempotency_Key. Uses `crypto.getRandomValues`, which
 * (unlike `crypto.randomUUID`) also exists outside secure contexts, such as the
 * Docker deployment served over plain HTTP on a LAN address.
 */
export function newIdempotencyKey(random: Pick<Crypto, "getRandomValues"> = globalThis.crypto): string {
  const bytes = random.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
