// Static checks of the deployment configuration (FB-RELEASE-PREP-01). They read compose.yaml,
// compose.bridge.yaml, apps/web/Dockerfile, .dockerignore, .env.example and docs/deployment.md and
// fail when a safe default is weakened: public bind, insecure cookies, trusted proxy headers, real AI,
// privileges, secrets in the image or a proxy example that lets a client choose its own address.
// They run no container and open no connection.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => readFileSync(join(root, file), "utf8");

const compose = read("compose.yaml");
const bridge = read("compose.bridge.yaml");
const aiReal = read("compose.ai-real.yaml");
const dockerfile = read("apps/web/Dockerfile");
const dockerignore = read(".dockerignore");
const envExample = read(".env.example");
const deployment = read("docs/deployment.md");

/** Lines of a file without comment-only lines. */
const code = (text) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

/** `KEY=value` assignments of an env template (comments skipped). */
function envDefaults(text) {
  const values = new Map();
  for (const line of text.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match !== null) values.set(match[1], match[2]);
  }
  return values;
}

describe("compose.yaml defaults", () => {
  const body = code(compose);

  it("publishes the port on 127.0.0.1 unless the operator chooses otherwise", () => {
    expect(body).toContain('"${FISCALBRIDGE_HOST_BIND:-127.0.0.1}:${FISCALBRIDGE_HOST_PORT:-3000}:3000"');
  });

  it.each([
    ["FISCALBRIDGE_INSECURE_COOKIES", "false"],
    ["FISCALBRIDGE_TRUSTED_PROXY_HOPS", "0"],
    ["AI_MODE", "deterministic"],
    ["AI_REAL_PROVIDER_ENABLED", "false"],
  ])("defaults %s to %s", (name, value) => {
    expect(body).toContain(`${name}: "\${${name}:-${value}}"`);
  });

  it("runs the production build", () => {
    expect(body).toMatch(/NODE_ENV: production/);
  });

  it("drops privileges: read-only root, no capabilities, no new privileges, bounded resources", () => {
    expect(body).toMatch(/^\s*read_only: true$/m);
    expect(body).toMatch(/cap_drop:\s*\n\s*- ALL/);
    expect(body).toContain("no-new-privileges:true");
    expect(body).toMatch(/^\s*mem_limit: \S+$/m);
    expect(body).toMatch(/^\s*cpus: \S+$/m);
    expect(body).toMatch(/^\s*pids_limit: \d+$/m);
  });

  it("asks for no privileged mode, host networking, host mounts or Docker socket", () => {
    expect(body).not.toMatch(/privileged:\s*true/);
    expect(body).not.toMatch(/network_mode:\s*host/);
    expect(body).not.toMatch(/^\s*volumes:/m);
    expect(body).not.toContain("docker.sock");
    expect(body).not.toMatch(/pid:\s*host|ipc:\s*host/);
  });

  it("carries no provider key or URL: AI credentials stay out of the compose file", () => {
    expect(body).not.toMatch(/FISCALBRIDGE_LLM_|DATABASE_URL|_API_KEY|SECRET|PASSWORD/);
  });

  it("only sets variables that the env template documents", () => {
    const documented = envDefaults(envExample);
    const block = /environment:\n((?:\s{6}.*\n)+)/.exec(body)?.[1] ?? "";
    const names = [...block.matchAll(/^\s{6}([A-Z][A-Z0-9_]*):/gm)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(5);
    // NODE_ENV, PORT and NODE_OPTIONS are runtime settings, not application configuration.
    const own = names.filter((name) => name.startsWith("FISCALBRIDGE_") || name.startsWith("AI_"));
    for (const name of own) expect(documented.has(name), `${name} is missing from .env.example`).toBe(true);
  });

  it("uses a health check that creates no Demo_Session", () => {
    expect(body).toContain("/samples/bank.csv");
    expect(body).not.toMatch(/api\/(demo|imports)/);
  });
});

describe("compose.bridge.yaml", () => {
  it("only switches to the default bridge network", () => {
    const body = code(bridge);
    expect(body).toContain("network_mode: bridge");
    expect(body).not.toMatch(/network_mode:\s*host|privileged|volumes:|ports:/);
  });
});

describe("Dockerfile", () => {
  const body = code(dockerfile);

  it("pins the base image by digest", () => {
    expect(body).toMatch(/^ARG NODE_IMAGE=node:24-[a-z-]+@sha256:[0-9a-f]{64}$/m);
  });

  it("runs as the unprivileged user and keeps AI off", () => {
    expect(body).toMatch(/^USER node$/m);
    expect(body).toMatch(/AI_MODE=deterministic/);
    expect(body).toMatch(/AI_REAL_PROVIDER_ENABLED=false/);
  });

  it("removes sharp and libvips from the standalone output", () => {
    expect(body).toContain("rm -rf apps/web/.next/standalone/node_modules/sharp apps/web/.next/standalone/node_modules/@img");
  });

  it("copies no environment file, key, tests, reports or Kiro metadata into the image", () => {
    expect(body).not.toMatch(/COPY[^\n]*\.env/);
    expect(body).not.toMatch(/COPY[^\n]*\b(reports|\.kiro|docs|tests|fixtures)\b/);
    expect(body).not.toMatch(/\b(ARG|ENV)\s+\w*(KEY|SECRET|TOKEN|PASSWORD)\w*/i);
  });

  it("carries a health check on a static file", () => {
    expect(body).toMatch(/HEALTHCHECK/);
    expect(body).toContain("/samples/bank.csv");
  });
});

describe(".dockerignore", () => {
  const lines = new Set(
    code(dockerignore)
      .split("\n")
      .map((line) => line.trim()),
  );

  it.each([".git", ".kiro", ".env", ".env.*", "!.env.example", "reports", "docs", "tests"])("lists %s", (entry) => {
    expect(lines.has(entry)).toBe(true);
  });
});

describe(".env.example", () => {
  const values = envDefaults(envExample);

  it.each([
    ["FISCALBRIDGE_BIND_HOST", "127.0.0.1"],
    ["FISCALBRIDGE_INSECURE_COOKIES", "false"],
    ["FISCALBRIDGE_TRUSTED_PROXY_HOPS", "0"],
    ["AI_MODE", "deterministic"],
    ["AI_REAL_PROVIDER_ENABLED", "false"],
    ["FISCALBRIDGE_HOST_BIND", "127.0.0.1"],
  ])("defaults %s to %s", (name, value) => {
    expect(values.get(name)).toBe(value);
  });

  it("holds no secret value: keys, URLs and database settings are empty placeholders", () => {
    for (const name of ["FISCALBRIDGE_LLM_BASE_URL", "FISCALBRIDGE_LLM_MODEL", "FISCALBRIDGE_LLM_API_KEY", "DATABASE_URL"]) {
      expect(values.get(name), name).toBe("");
    }
  });
});

describe("docs/deployment.md reverse proxy examples", () => {
  const caddy = /```\nfiscalbridge\.example\.test \{[\s\S]*?\n\}\n```/.exec(deployment)?.[0] ?? "";
  const nginx = /```\nclient_max_body_size[\s\S]*?\n\}\n```/.exec(deployment)?.[0] ?? "";

  it("contains both examples", () => {
    expect(caddy).not.toBe("");
    expect(nginx).not.toBe("");
  });

  it("adds Strict-Transport-Security (the app does not) and allows the 2 MB + 64 KB body", () => {
    for (const example of [caddy, nginx]) expect(example).toContain("Strict-Transport-Security");
    expect(nginx).toContain("client_max_body_size 3m;");
    expect(caddy).toContain("max_size 3MB");
  });

  it("keeps the original Host and overwrites X-Forwarded-For with the address it saw", () => {
    expect(nginx).toContain("proxy_set_header Host $http_host;");
    expect(nginx).toContain("proxy_set_header X-Forwarded-For $remote_addr;");
    // Appending a client-supplied chain is only safe with a matching hop count; the example uses one hop.
    expect(nginx).not.toContain("$proxy_add_x_forwarded_for");
  });

  it("forwards to the loopback address the compose file publishes on", () => {
    expect(caddy).toContain("reverse_proxy 127.0.0.1:3000");
    expect(nginx).toContain("proxy_pass http://127.0.0.1:3000;");
  });

  it("states the preconditions of FISCALBRIDGE_TRUSTED_PROXY_HOPS", () => {
    expect(deployment).toContain("FISCALBRIDGE_TRUSTED_PROXY_HOPS=1");
    expect(deployment).toMatch(/reachable exclusively through the proxy/);
  });
});

describe("compose.ai-real.yaml (FB-AI-REAL-01)", () => {
  const body = code(aiReal);
  const environment = /environment:\n((?:\s{6}.*\n?)+)/.exec(body)?.[1] ?? "";
  const assignments = new Map([...environment.matchAll(/^\s{6}([A-Z][A-Z0-9_]*): "(.*)"$/gm)].map((match) => [match[1], match[2]]));

  it("is the only compose file that switches real AI on", () => {
    expect(assignments.get("AI_MODE")).toBe("real");
    expect(assignments.get("AI_REAL_PROVIDER_ENABLED")).toBe("true");
    expect(code(compose)).not.toMatch(/AI_MODE: "real"|AI_REAL_PROVIDER_ENABLED: "true"/);
    expect(code(compose)).not.toMatch(/FISCALBRIDGE_LLM_/);
  });

  it.each(["FISCALBRIDGE_LLM_BASE_URL", "FISCALBRIDGE_LLM_MODEL", "FISCALBRIDGE_LLM_API_KEY"])(
    "requires %s from the environment and never defaults it",
    (name) => {
      expect(assignments.get(name)).toMatch(new RegExp(`^\\$\\{${name}:\\?[^}]+\\}$`));
    },
  );

  it("holds no key, token or URL value, and passes nothing at build time", () => {
    expect(body).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    expect(body).not.toMatch(/https?:\/\//);
    expect(body).not.toMatch(/^\s*(build|args):/m);
    expect(body).not.toMatch(/ports:|volumes:|privileged|network_mode/);
  });

  it("only sets variables that the env template documents, with the same defaults", () => {
    const documented = envDefaults(envExample);
    for (const [name, value] of assignments) {
      expect(documented.has(name), `${name} is missing from .env.example`).toBe(true);
      const fallback = /^\$\{[A-Z0-9_]+:-([^}]*)\}$/.exec(value)?.[1];
      if (fallback !== undefined) expect(fallback, `${name} default drifted from .env.example`).toBe(documented.get(name));
    }
  });

  it("sets every Global_AI_Limits variable, so real mode can start", () => {
    for (const name of ["AI_GLOBAL_CALLS_PER_MINUTE", "AI_GLOBAL_MAX_CONCURRENT", "AI_GLOBAL_DAILY_CALLS", "AI_GLOBAL_DAILY_TOKENS"]) {
      expect(assignments.has(name), name).toBe(true);
    }
  });
});

describe(".env.example AI budget (FB-AI-REAL-01)", () => {
  const values = envDefaults(envExample);

  it.each([
    ["AI_GLOBAL_DAILY_CALLS", "100"],
    ["AI_SESSION_MAX_CALLS", "10"],
    ["AI_GLOBAL_MAX_CONCURRENT", "2"],
    ["AI_MAX_OUTPUT_TOKENS", "800"],
    ["AI_MAX_INPUT_TOKENS", "3000"],
    ["AI_REASONING_EFFORT", "none"],
  ])("sets the owner's initial target %s to %s", (name, value) => {
    expect(values.get(name)).toBe(value);
  });

  it("keeps the daily token budget at calls x (input + output), the most the other limits allow", () => {
    const calls = Number(values.get("AI_GLOBAL_DAILY_CALLS"));
    const perCall = Number(values.get("AI_MAX_INPUT_TOKENS")) + Number(values.get("AI_MAX_OUTPUT_TOKENS"));
    expect(Number(values.get("AI_GLOBAL_DAILY_TOKENS"))).toBe(calls * perCall);
  });

  it("keeps real AI off and the provider values empty: the template alone cannot call a provider", () => {
    expect(values.get("AI_MODE")).toBe("deterministic");
    expect(values.get("AI_REAL_PROVIDER_ENABLED")).toBe("false");
    expect(values.get("FISCALBRIDGE_LLM_API_KEY")).toBe("");
  });
});