// Network interface the Web_App listens on (FB-SEC-01).
//
// Default: 127.0.0.1, so a local build is never reachable from other machines.
// FISCALBRIDGE_BIND_HOST selects another interface explicitly; only the values
// in ALLOWED_BIND_HOSTS are accepted (0.0.0.0 / :: for Docker or a reverse
// proxy on the same host). Anything else is a configuration error: the server
// does not start instead of guessing.
//
// The generic HOSTNAME variable is deliberately ignored as an input: shells
// and container runtimes set it to the machine or container name, which would
// bind to a non-loopback interface by accident. The start scripts write the
// resolved value into HOSTNAME (and `--hostname`) for Next.js themselves.

/** Interface used when FISCALBRIDGE_BIND_HOST is absent or empty. */
export const DEFAULT_BIND_HOST = "127.0.0.1";

/** Accepted FISCALBRIDGE_BIND_HOST values. */
export const ALLOWED_BIND_HOSTS = Object.freeze(["127.0.0.1", "::1", "localhost", "0.0.0.0", "::"]);

/**
 * The bind host from `env.FISCALBRIDGE_BIND_HOST`.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ ok: true, host: string, allInterfaces: boolean } | { ok: false, message: string }}
 */
export function resolveBindHost(env) {
  const raw = env.FISCALBRIDGE_BIND_HOST;
  const value = raw === undefined ? "" : raw.trim();
  if (value === "") return { ok: true, host: DEFAULT_BIND_HOST, allInterfaces: false };
  if (!ALLOWED_BIND_HOSTS.includes(value)) {
    return { ok: false, message: `FISCALBRIDGE_BIND_HOST must be one of ${ALLOWED_BIND_HOSTS.join(", ")} (default ${DEFAULT_BIND_HOST}).` };
  }
  return { ok: true, host: value, allInterfaces: value === "0.0.0.0" || value === "::" };
}
