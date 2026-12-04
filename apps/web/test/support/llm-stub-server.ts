import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * Local stub of an OpenAI-compatible chat completions server for the
 * OpenAI_Compatible_Adapter integration tests (Requirement 10.19).
 *
 * Listens on 127.0.0.1 with an ephemeral port (port 0), so tests never need a
 * fixed port and never leave the loopback interface. The behaviour of the next
 * requests is set with `setBehavior`; every request is recorded with method,
 * path, headers and parsed JSON body, plus a `closed` promise that settles
 * when the response finishes or the client disconnects (`finished: false`).
 * `close()` destroys every open connection, so slow handlers never keep the
 * test process alive.
 */

export const STUB_BASE_PATH = "/v1";
export const STUB_COMPLETIONS_PATH = `${STUB_BASE_PATH}/chat/completions`;
/** Where `redirect` points; a followed redirect would show up as a second recorded request. */
export const STUB_REDIRECT_TARGET = `${STUB_BASE_PATH}/redirected/chat/completions`;

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const OVERSIZED_CHUNK = 64 * 1024;

export type StubContent = (body: unknown) => string | Promise<string>;

export type StubBehavior =
  /** 200 chat completion; `content` builds the message content from the request body. */
  | { readonly kind: "completion"; readonly content?: StubContent }
  /** Waits `ms` before answering like `completion`; the wait is cancelled when the client disconnects. */
  | { readonly kind: "delay"; readonly ms: number; readonly content?: StubContent }
  /** Non-2xx status with a JSON error body. */
  | { readonly kind: "status"; readonly status: number }
  /** 200 with a body that is not JSON. */
  | { readonly kind: "malformed" }
  /** 200 completion asking for a tool call. */
  | { readonly kind: "tool_calls" }
  /** 200 streamed (chunked, no content-length) body of `bytes` bytes. */
  | { readonly kind: "oversized"; readonly bytes: number }
  /** 302 to STUB_REDIRECT_TARGET. */
  | { readonly kind: "redirect" }
  /** Resets the TCP connection without any response. */
  | { readonly kind: "reset" };

export interface StubRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  /** Parsed JSON body; undefined when the body is empty or not JSON. */
  readonly body: unknown;
  /** Settles when the response finished (`true`) or the connection closed first (`false`). */
  readonly closed: Promise<{ readonly finished: boolean }>;
}

export interface LlmStubServer {
  /** `http://127.0.0.1:<port>/v1`, usable as FISCALBRIDGE_LLM_BASE_URL. */
  readonly baseUrl: string;
  readonly requests: readonly StubRequest[];
  setBehavior(behavior: StubBehavior): void;
  /** Clears recorded requests and restores the default `completion` behaviour. */
  reset(): void;
  close(): Promise<void>;
}

export const STUB_DEFAULT_CONTENT = '{"summary":"stub"}';
export const STUB_USAGE = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } as const;

export function completionJson(content: string | null, extraMessage: Record<string, unknown> = {}, finishReason = "stop"): string {
  return JSON.stringify({
    id: "cmpl-stub-1",
    object: "chat.completion",
    created: 0,
    model: "stub",
    choices: [{ index: 0, message: { role: "assistant", content, ...extraMessage }, finish_reason: finishReason }],
    usage: STUB_USAGE,
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error("STUB_REQUEST_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function parseJson(text: string): unknown {
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function sendJson(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  if (res.destroyed) return;
  res.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers });
  res.end(body);
}

async function sendCompletion(res: ServerResponse, body: unknown, content: StubContent | undefined): Promise<void> {
  const text = content === undefined ? STUB_DEFAULT_CONTENT : await content(body);
  sendJson(res, 200, completionJson(text));
}

async function sendOversized(res: ServerResponse, bytes: number): Promise<void> {
  res.writeHead(200, { "content-type": "application/json" });
  const head = '{"choices":[{"index":0,"message":{"role":"assistant","content":"';
  const tail = '"},"finish_reason":"stop"}]}';
  res.write(head);
  let sent = head.length + tail.length;
  while (sent < bytes && !res.destroyed) {
    const size = Math.min(OVERSIZED_CHUNK, bytes - sent);
    const ok = res.write("x".repeat(size));
    sent += size;
    if (!ok) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          res.off("drain", done);
          res.off("close", done);
          resolve();
        };
        res.on("drain", done);
        res.on("close", done);
      });
    }
  }
  if (!res.destroyed) res.end(tail);
}

export async function startLlmStubServer(): Promise<LlmStubServer> {
  let behavior: StubBehavior = { kind: "completion" };
  const requests: StubRequest[] = [];

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const closed = new Promise<{ finished: boolean }>((resolve) => {
      res.on("close", () => {
        resolve({ finished: res.writableFinished });
      });
    });
    // Suppress write-after-disconnect errors; the test observes `closed` instead.
    res.on("error", () => undefined);
    const raw = await readBody(req);
    const body = parseJson(raw);
    const path = req.url ?? "";
    requests.push({ method: req.method ?? "", path, headers: req.headers, body, closed });

    if (path === STUB_REDIRECT_TARGET) {
      await sendCompletion(res, body, undefined);
      return;
    }
    if (path !== STUB_COMPLETIONS_PATH) {
      sendJson(res, 404, '{"error":{"message":"not found"}}');
      return;
    }
    const current = behavior;
    switch (current.kind) {
      case "completion":
        await sendCompletion(res, body, current.content);
        return;
      case "delay": {
        const finishedWaiting = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            resolve(true);
          }, current.ms);
          res.on("close", () => {
            clearTimeout(timer);
            resolve(false);
          });
        });
        if (finishedWaiting) await sendCompletion(res, body, current.content);
        return;
      }
      case "status":
        sendJson(res, current.status, '{"error":{"message":"stub error","type":"stub"}}');
        return;
      case "malformed":
        sendJson(res, 200, '{"choices": [ not json');
        return;
      case "tool_calls":
        sendJson(
          res,
          200,
          completionJson(null, { tool_calls: [{ id: "call-1", type: "function", function: { name: "approve_match", arguments: "{}" } }] }, "tool_calls"),
        );
        return;
      case "oversized":
        await sendOversized(res, current.bytes);
        return;
      case "redirect":
        sendJson(res, 302, "{}", { location: STUB_REDIRECT_TARGET });
        return;
      case "reset":
        req.socket.resetAndDestroy();
        return;
    }
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) sendJson(res, 500, '{"error":{"message":"stub failure"}}');
      else res.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${String(port)}${STUB_BASE_PATH}`,
    requests,
    setBehavior(next: StubBehavior): void {
      behavior = next;
    },
    reset(): void {
      requests.length = 0;
      behavior = { kind: "completion" };
    },
    close(): Promise<void> {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      });
    },
  };
}
