import * as diagnosticsChannel from "node:diagnostics_channel";
import * as net from "node:net";

/*
 * Network guard for tests (Requirement 10.19, tech steering: tests never open
 * network connections to non-local hosts).
 *
 * `installNetworkGuard()` blocks and records every outbound connection whose
 * target host is not local (localhost, 127.0.0.0/8, ::1). Three layers:
 *
 *  1. `globalThis.fetch` wrapper: checks the URL host before calling the real
 *     fetch and rejects with NetworkGuardError. Code that looks up the global
 *     `fetch` at call time (the OpenAI_Compatible_Adapter does) goes through it.
 *  2. `net.Socket.prototype.connect` patch: the blocking layer below every
 *     client socket. `net.connect`, `tls.connect` (a TLSSocket calls the same
 *     prototype method) and Node's built-in fetch (undici, whose connector calls
 *     `net.connect` / `tls.connect`) all end here. The patch throws
 *     NetworkGuardError synchronously, before the DNS lookup, so a blocked
 *     host never reaches the resolver; undici reports it as
 *     `TypeError("fetch failed", { cause: NetworkGuardError })`.
 *  3. `undici:client:beforeConnect` diagnostics channel: records the hostname
 *     undici is about to connect to. Subscribers cannot cancel a connection,
 *     so this layer only records; it catches a connector that bypasses `net`.
 *
 * Every blocked or observed non-local target is appended to `violations`.
 * Tests assert `takeViolations()` is empty after each test, so any attempt
 * fails the test even when the code under test swallows the error.
 * Unix sockets and named pipes (`path` option) are local IPC and allowed.
 */

export type NetworkGuardLayer = "fetch" | "socket" | "undici";

export interface NetworkGuardViolation {
  readonly layer: NetworkGuardLayer;
  readonly host: string;
}

export class NetworkGuardError extends Error {
  readonly code = "NETWORK_GUARD_NON_LOCAL_HOST";
  constructor(readonly host: string) {
    super(`NETWORK_GUARD_NON_LOCAL_HOST: ${host}`);
    this.name = "NetworkGuardError";
  }
}

export interface NetworkGuard {
  /** The fetch that was global before installation (still socket-guarded). */
  readonly unwrappedFetch: typeof fetch;
  /** Returns and clears the recorded violations. */
  takeViolations(): NetworkGuardViolation[];
  /** Restores fetch, the socket prototype and the channel subscription. */
  uninstall(): void;
}

const UNDICI_BEFORE_CONNECT = "undici:client:beforeConnect";

/** True for localhost, 127.0.0.0/8 and ::1 (with or without brackets or IPv4-mapped form). */
export function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  const v4 = h.startsWith("::ffff:") ? h.slice("::ffff:".length) : h;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Target host of a `Socket#connect` call, or undefined for IPC paths and the
 * implicit default host (localhost). Handles `(options[, cb])`,
 * `(port[, host][, cb])`, `(path[, cb])` and the normalized `[options, cb]`
 * array that `net.connect` passes internally.
 */
function socketTarget(args: readonly unknown[]): string | undefined {
  let first = args[0];
  if (Array.isArray(first)) first = (first as unknown[])[0];
  if (isRecord(first)) {
    if (typeof first.path === "string") return undefined;
    return typeof first.host === "string" ? first.host : undefined;
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return typeof args[1] === "string" ? args[1] : undefined;
  }
  return undefined;
}

function fetchTarget(input: Parameters<typeof fetch>[0]): string | undefined {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return URL.canParse(href) ? new URL(href).hostname : undefined;
}

export function installNetworkGuard(): NetworkGuard {
  const violations: NetworkGuardViolation[] = [];
  const record = (layer: NetworkGuardLayer, host: string): void => {
    violations.push({ layer, host });
  };

  // ---- 1. fetch wrapper
  const unwrappedFetch = globalThis.fetch;
  const guardedFetch: typeof fetch = (input, init) => {
    const host = fetchTarget(input);
    if (host !== undefined && !isLocalHost(host)) {
      record("fetch", host);
      return Promise.reject(new NetworkGuardError(host));
    }
    return unwrappedFetch(input, init);
  };
  globalThis.fetch = guardedFetch;

  // ---- 2. socket connect patch
  const proto = net.Socket.prototype as unknown as Record<string, unknown>;
  const originalConnect = proto.connect as (this: net.Socket, ...args: unknown[]) => net.Socket;
  proto.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
    const host = socketTarget(args);
    if (host !== undefined && !isLocalHost(host)) {
      record("socket", host);
      throw new NetworkGuardError(host);
    }
    return originalConnect.apply(this, args);
  };

  // ---- 3. undici diagnostics channel (record only)
  const onBeforeConnect = (message: unknown): void => {
    if (!isRecord(message) || !isRecord(message.connectParams)) return;
    const hostname = message.connectParams.hostname;
    if (typeof hostname === "string" && !isLocalHost(hostname)) record("undici", hostname);
  };
  diagnosticsChannel.subscribe(UNDICI_BEFORE_CONNECT, onBeforeConnect);

  let installed = true;
  return {
    unwrappedFetch,
    takeViolations(): NetworkGuardViolation[] {
      return violations.splice(0);
    },
    uninstall(): void {
      if (!installed) return;
      installed = false;
      diagnosticsChannel.unsubscribe(UNDICI_BEFORE_CONNECT, onBeforeConnect);
      proto.connect = originalConnect;
      if (globalThis.fetch === guardedFetch) globalThis.fetch = unwrappedFetch;
    },
  };
}
