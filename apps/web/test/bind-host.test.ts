import { describe, expect, it } from "vitest";
import { ALLOWED_BIND_HOSTS, DEFAULT_BIND_HOST, resolveBindHost } from "../scripts/bind-host.mjs";
/*
 * FB-SEC-01: the Web_App listens on 127.0.0.1 unless FISCALBRIDGE_BIND_HOST
 * selects another allowed interface explicitly. HOSTNAME (set by shells and
 * container runtimes to the machine name) is never an input.
 */
describe("resolveBindHost", () => {
  it("defaults to 127.0.0.1", () => {
    expect(DEFAULT_BIND_HOST).toBe("127.0.0.1");
    expect(resolveBindHost({})).toEqual({ ok: true, host: "127.0.0.1", allInterfaces: false });
    expect(resolveBindHost({ FISCALBRIDGE_BIND_HOST: "  " })).toEqual({ ok: true, host: "127.0.0.1", allInterfaces: false });
  });
  it("ignores HOSTNAME", () => {
    expect(resolveBindHost({ HOSTNAME: "0.0.0.0" })).toEqual({ ok: true, host: "127.0.0.1", allInterfaces: false });
    expect(resolveBindHost({ HOSTNAME: "build-agent-7" })).toEqual({ ok: true, host: "127.0.0.1", allInterfaces: false });
  });
  it("accepts all interfaces only when set explicitly", () => {
    expect(resolveBindHost({ FISCALBRIDGE_BIND_HOST: "0.0.0.0" })).toEqual({ ok: true, host: "0.0.0.0", allInterfaces: true });
    expect(resolveBindHost({ FISCALBRIDGE_BIND_HOST: "::" })).toEqual({ ok: true, host: "::", allInterfaces: true });
    expect(resolveBindHost({ FISCALBRIDGE_BIND_HOST: "::1" })).toEqual({ ok: true, host: "::1", allInterfaces: false });
    expect(ALLOWED_BIND_HOSTS).toEqual(["127.0.0.1", "::1", "localhost", "0.0.0.0", "::"]);
  });
  it.each(["198.51.100.10", "example.com", "0.0.0.0:80", "*", "127.0.0.1 0.0.0.0"])("rejects %s", (value) => {
    const result = resolveBindHost({ FISCALBRIDGE_BIND_HOST: value });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("FISCALBRIDGE_BIND_HOST must be one of");
  });
});
