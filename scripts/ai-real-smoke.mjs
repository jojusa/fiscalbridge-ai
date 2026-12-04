#!/usr/bin/env node
// Controlled check of real AI against a running FiscalBridge AI app (FB-AI-REAL-01). Demo with synthetic data.
//
//   node scripts/ai-real-smoke.mjs                       one explanation, app on http://127.0.0.1:3000
//   node scripts/ai-real-smoke.mjs --count 2             up to 3 explanations, each for a different anomaly
//   node scripts/ai-real-smoke.mjs --url http://127.0.0.1:3100
//
// What it does: it opens the built-in demo ("Try instant demo", synthetic data), lists the anomalies of
// the run and asks the app to explain the first ones. The APP calls the provider, so each explanation
// that reports source "AI" is one billable provider call (at most a few thousandths of a dollar).
// Start the app first, with the limits you want to test (docs/ai-real.md).
//
// What it does not do: it never reads or prints the API key, the prompt or the model text. It talks only
// to the loopback address of the app (a non-local --url is refused) and prints, per explanation, the
// source label, the fallback reason code and the size of the answer. The exit code is 0 only when every
// explanation came from the real model (source "AI") with no fallback reason.
import process from "node:process";

// Web-platform globals of Node.js 24 that the repository's ESLint globals list does not name.
const { AbortSignal, fetch } = globalThis;

const DEFAULT_URL = "http://127.0.0.1:3000";
const MAX_COUNT = 3;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function readArguments(argv) {
  let url = DEFAULT_URL;
  let count = 1;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--url") url = argv[(index += 1)] ?? "";
    else if (flag === "--count") count = Number(argv[(index += 1)]);
    else throw new Error(`Unknown argument ${flag}. Use --url <http://127.0.0.1:PORT> or --count <1-${String(MAX_COUNT)}>.`);
  }
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) throw new Error(`--count must be an integer from 1 to ${String(MAX_COUNT)}.`);
  if (!URL.canParse(url)) throw new Error("--url is not a valid URL.");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error("--url must be an http://127.0.0.1, http://localhost or http://[::1] address: this script only talks to the local app.");
  }
  return { base: parsed.origin, count };
}

/** `name=value` of the session cookie the app set, for the Cookie request header. */
function sessionCookie(response) {
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("fb_session="));
  return cookie === undefined ? undefined : cookie.split(";")[0];
}

async function call(base, path, init, cookie) {
  const headers = { Accept: "application/json", ...(init?.body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie === undefined ? {} : { Cookie: cookie }) };
  const response = await fetch(`${base}${path}`, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(60_000) });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, body, response };
}

async function main() {
  const { base, count } = readArguments(process.argv.slice(2));

  const demo = await call(base, "/api/demo", { method: "POST", body: "{}" });
  const cookie = sessionCookie(demo.response);
  if ((demo.status !== 200 && demo.status !== 201) || cookie === undefined || typeof demo.body?.runId !== "string") {
    throw new Error(`Instant demo failed (HTTP ${String(demo.status)}). Is the app running at ${base}?`);
  }
  const runId = demo.body.runId;

  const list = await call(base, `/api/runs/${encodeURIComponent(runId)}/anomalies`, { method: "GET" }, cookie);
  const rows = list.body?.page?.rows;
  if (list.status !== 200 || !Array.isArray(rows) || rows.length === 0) throw new Error(`Could not list anomalies (HTTP ${String(list.status)}).`);
  // Amount_Difference anomalies first: they carry the richest evidence. Then the rest in listed order.
  const ordered = [...rows.filter((row) => row.type === "Amount_Difference"), ...rows.filter((row) => row.type !== "Amount_Difference")];

  let real = 0;
  for (const row of ordered.slice(0, count)) {
    const started = Date.now();
    const explained = await call(base, `/api/runs/${encodeURIComponent(runId)}/explanations`, { method: "POST", body: JSON.stringify({ anomalyId: row.anomalyId }) }, cookie);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (explained.status !== 200 || typeof explained.body?.source !== "string") {
      console.log(`${row.type}: HTTP ${String(explained.status)}${explained.body?.error?.code === undefined ? "" : ` ${String(explained.body.error.code)}`} (${seconds} s)`);
      continue;
    }
    const { source, fallbackReason, explanation } = explained.body;
    if (source === "AI" && fallbackReason === undefined) real += 1;
    console.log(
      `${row.type}: source=${source} fallback=${fallbackReason ?? "none"} summaryChars=${String(explanation?.summary?.length ?? 0)} facts=${String(explanation?.verifiedFacts?.length ?? 0)} (${seconds} s)`,
    );
  }

  const asked = Math.min(count, ordered.length);
  console.log(`${String(real)} of ${String(asked)} explanations came from the real model.`);
  if (real !== asked) {
    console.log("Not real AI: see the fallback code above and the table in docs/ai-real.md.");
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`ai-real-smoke: ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
});
