import { isIP } from "node:net";
import { sha256Hex } from "@fiscalbridge/financial-contracts";

/*
 * Client identity for per-client limits (Requirement 14.11; FB-CERT-01).
 *
 * Next.js route handlers do not expose the socket address. Next.js sets
 * X-Forwarded-For to the socket address only when the request has none, so a
 * client that talks to the app directly can write any value there. The header
 * is therefore read only when the operator declares N trusted reverse proxies
 * (FISCALBRIDGE_TRUSTED_PROXY_HOPS ≥ 1) and the app is reachable only through
 * them. Each trusted proxy appends the address it received the request from,
 * so the entry N positions from the right is the client address seen by the
 * outermost trusted proxy; entries further left are client-supplied and
 * ignored. X-Real-IP, Forwarded and CDN-specific headers are never read.
 *
 * With hops = 0 there is no client key: only the process-wide limits apply.
 * With hops ≥ 1 a request whose header is missing, oversized, too short for
 * the chain or not an IP address gets the shared UNIDENTIFIED_CLIENT_KEY, so
 * it cannot escape the per-client limit by sending garbage.
 *
 * An IPv6 client is keyed by its /64 network (the first four groups), because
 * one subscriber normally controls a whole /64 and could otherwise rotate the
 * host part to evade the limit. An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is
 * keyed as the IPv4 address it carries. An address with a zone identifier
 * (fe80::1%eth0) is not a forwarded client address and is unidentified.
 *
 * The key is a SHA-256 hash; the address is never stored raw or logged.
 */

/** Longest X-Forwarded-For value examined (bounded work per request). */
export const MAX_FORWARDED_FOR_LENGTH = 1024;
/** Rate-limit key shared by every request without a usable client address. */
export const UNIDENTIFIED_CLIENT_KEY = "unidentified";

/** Parses one IPv4 dotted quad that `isIP` accepted into its four octets. */
function octetsOf(text: string): readonly number[] {
  return text.split(".").map((part) => Number.parseInt(part, 10));
}

/**
 * The eight 16-bit groups of an IPv6 address that `isIP` accepted (lowercase,
 * no zone), with `::` expanded and an embedded dotted IPv4 tail folded into the
 * last two groups. Undefined only for input `isIP` would not have accepted.
 */
function ipv6Groups(address: string): readonly number[] | undefined {
  let text = address;
  const split = text.lastIndexOf(":");
  const tail = text.slice(split + 1);
  if (tail.includes(".")) {
    const [a = 0, b = 0, c = 0, d = 0] = octetsOf(tail);
    text = `${text.slice(0, split + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const side = (value: string | undefined): string[] => (value === undefined || value === "" ? [] : value.split(":"));
  const head = side(halves[0]);
  const rest = side(halves[1]);
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const parts = [...head, ...Array.from({ length: Math.max(0, fill) }, () => "0"), ...rest];
  if (parts.length !== 8) return undefined;
  const groups = parts.map((part) => Number.parseInt(part, 16));
  return groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : undefined;
}

/** Text that identifies the client network: the IPv4 address or the /64 prefix of an IPv6 address. */
function networkOf(address: string): string | undefined {
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6 || address.includes("%")) return undefined;
  const groups = ipv6Groups(address);
  if (groups === undefined) return undefined;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff].map(String).join(".");
  }
  return `v6:${[g0, g1, g2, g3].map((group) => group.toString(16).padStart(4, "0")).join(":")}`;
}

/** Per-client rate-limit key, or undefined when no proxy is trusted. */
export function clientRateLimitKey(headers: Pick<Headers, "get">, trustedProxyHops: number): string | undefined {
  if (trustedProxyHops < 1) return undefined;
  const raw = headers.get("x-forwarded-for");
  if (raw === null || raw.length > MAX_FORWARDED_FOR_LENGTH) return UNIDENTIFIED_CLIENT_KEY;
  const entries = raw.split(",");
  const index = entries.length - trustedProxyHops;
  if (index < 0) return UNIDENTIFIED_CLIENT_KEY;
  const address = (entries[index] ?? "").trim().toLowerCase();
  const network = networkOf(address);
  return network === undefined ? UNIDENTIFIED_CLIENT_KEY : sha256Hex(`client:${network}`);
}
