import { describe, expect, it } from "vitest";
import { MAX_REQUEST_BODY_BYTES } from "./constants";
import { checkDeclaredLength, readBodyBytes, readJsonBody, readMultipartForm } from "./body";

const URL_ = "http://localhost/api/imports";

/** A request whose body is streamed in chunks, without Content-Length. */
function streamedRequest(totalBytes: number, chunkBytes = 64 * 1024): Request {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      sent += size;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
  return new Request(URL_, { method: "POST", body, duplex: "half" } as RequestInit);
}

/** A request with a fixed-size body and the Content-Length header a client would send (undici's Request leaves it unset). */
function sizedRequest(bytes: number, headers: Record<string, string> = {}): Request {
  return new Request(URL_, { method: "POST", body: new Uint8Array(bytes).fill(0x61), headers: { ...headers, "content-length": String(bytes) } });
}

describe("body limit of 2 MB + 64 KB", () => {
  it("is 2,162,688 bytes", () => {
    expect(MAX_REQUEST_BODY_BYTES).toBe(2_162_688);
  });

  it("accepts exactly the limit with Content-Length", async () => {
    const request = sizedRequest(MAX_REQUEST_BODY_BYTES);
    expect(request.headers.get("content-length")).toBe(String(MAX_REQUEST_BODY_BYTES));
    const read = await readBodyBytes(request);
    expect(read.ok && read.value.byteLength).toBe(MAX_REQUEST_BODY_BYTES);
  });

  it("rejects one byte over the limit with Content-Length, before reading", async () => {
    const request = sizedRequest(MAX_REQUEST_BODY_BYTES + 1);
    expect(checkDeclaredLength(request.headers)).toEqual({ ok: false, error: "PAYLOAD_TOO_LARGE" });
    expect(await readBodyBytes(request)).toEqual({ ok: false, error: "PAYLOAD_TOO_LARGE" });
  });

  it("accepts exactly the limit when streamed without Content-Length", async () => {
    const request = streamedRequest(MAX_REQUEST_BODY_BYTES);
    expect(request.headers.get("content-length")).toBeNull();
    const read = await readBodyBytes(request);
    expect(read.ok && read.value.byteLength).toBe(MAX_REQUEST_BODY_BYTES);
  });

  it("rejects one byte over the limit when streamed without Content-Length", async () => {
    expect(await readBodyBytes(streamedRequest(MAX_REQUEST_BODY_BYTES + 1))).toEqual({ ok: false, error: "PAYLOAD_TOO_LARGE" });
  });

  it("stops counting a long stream at the limit instead of buffering it", async () => {
    expect(await readBodyBytes(streamedRequest(50 * 1024 * 1024, 1024 * 1024))).toEqual({ ok: false, error: "PAYLOAD_TOO_LARGE" });
  });

  it("treats a malformed Content-Length as BODY_INVALID", () => {
    expect(checkDeclaredLength(new Headers({ "content-length": "12abc" }))).toEqual({ ok: false, error: "BODY_INVALID" });
    expect(checkDeclaredLength(new Headers())).toEqual({ ok: true, value: undefined });
  });
});

describe("readJsonBody", () => {
  it("parses application/json", async () => {
    const request = new Request(URL_, { method: "POST", body: '{"reason":"ok","amount":"12345678901234567890"}', headers: { "content-type": "application/json; charset=utf-8" } });
    expect(await readJsonBody(request)).toEqual({ ok: true, value: { reason: "ok", amount: "12345678901234567890" } });
  });

  it("reports malformed JSON, invalid UTF-8 and other media types", async () => {
    const json = { "content-type": "application/json" };
    expect(await readJsonBody(new Request(URL_, { method: "POST", body: "{", headers: json }))).toEqual({ ok: false, error: "BODY_INVALID" });
    expect(await readJsonBody(new Request(URL_, { method: "POST", body: new Uint8Array([0x22, 0xff, 0x22]), headers: json }))).toEqual({
      ok: false,
      error: "BODY_INVALID",
    });
    expect(await readJsonBody(new Request(URL_, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } }))).toEqual({
      ok: false,
      error: "UNSUPPORTED_MEDIA_TYPE",
    });
  });
});

describe("readMultipartForm", () => {
  it("parses a CSV upload in memory", async () => {
    const form = new FormData();
    form.set("file", new Blob(["date,amount\n2026-01-02,10.00\n"], { type: "text/csv" }), "bank.csv");
    form.set("source", "bank");
    const read = await readMultipartForm(new Request(URL_, { method: "POST", body: form }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.get("source")).toBe("bank");
    const file = read.value.get("file");
    expect(file instanceof Blob ? await file.text() : null).toBe("date,amount\n2026-01-02,10.00\n");
  });

  it("rejects a missing boundary, a corrupt body and a body over the limit", async () => {
    expect(await readMultipartForm(new Request(URL_, { method: "POST", body: "x", headers: { "content-type": "multipart/form-data" } }))).toEqual({
      ok: false,
      error: "UNSUPPORTED_MEDIA_TYPE",
    });
    expect(
      await readMultipartForm(new Request(URL_, { method: "POST", body: "garbage", headers: { "content-type": "multipart/form-data; boundary=abc" } })),
    ).toEqual({ ok: false, error: "BODY_INVALID" });
    expect(await readMultipartForm(sizedRequest(MAX_REQUEST_BODY_BYTES + 1, { "content-type": "multipart/form-data; boundary=abc" }))).toEqual({
      ok: false,
      error: "PAYLOAD_TOO_LARGE",
    });
  });
});
