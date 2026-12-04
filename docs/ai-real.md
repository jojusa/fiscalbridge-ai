# Real AI for the public demo

Demo with synthetic data. Not production financial software.

Real AI is **off by default** and stays off until you set the variables below. The deterministic engine decides every match, amount and status. The model only explains: its answer is checked against the reconciliation result and replaced by the deterministic explanation when any check fails.

## What runs

| Item | Value |
|---|---|
| Provider | OpenAI, Chat Completions (`POST /v1/chat/completions`), plain `fetch`, no SDK |
| Preferred model | GPT-6 Luna, API id **`gpt-6-luna`** (default snapshot, no dated snapshot exists) |
| Where the code is | `apps/web/src/server/ai/openai-adapter.ts` (the only module that talks to a model) |
| Output format | Strict Structured Outputs (`json_schema`, `strict: true`) for the explanation schema, then the same validator as before |
| Tools | None. The request has no `tools`, `tool_choice`, functions or web search |
| Stored by the provider | `store: false` |

The model is configurable: `FISCALBRIDGE_LLM_MODEL` is an ordinary value. Other GPT-6 models use the same request, but check `AI_REASONING_EFFORT` (below) because they accept different values.

### Request shape for a reasoning model

Checked against the OpenAI model page for `gpt-6-luna` and the Chat Completions reference (December 2026). I made no billable call, so the first real call is the first proof against the live API.

| Field | Sent | Why |
|---|---|---|
| `max_completion_tokens` | `min(request budget, AI_MAX_OUTPUT_TOKENS)`, default 800 | The reference marks `max_tokens` as deprecated and incompatible with reasoning models. `max_completion_tokens` also bounds reasoning tokens, so billed output cannot pass 800 |
| `reasoning_effort` | `AI_REASONING_EFFORT`, default `none` | Luna's default is `medium`. Reasoning tokens would spend the 800-token budget before any JSON is written. Luna supports `none` |
| `response_format` | `json_schema`, strict | Luna lists Structured Outputs as supported. The JSON mode it replaces is not listed for GPT-6 |
| `temperature`, `top_p` | not sent | Not accepted by the GPT-6 family with reasoning on. Repeatability comes from the validator and the session cache |
| `store` | `false` | Keeps the exchange out of stored completions |

Strict mode forces optional fields to be present, so the schema makes them nullable and the adapter drops the nulls before validation. An answer cut off by the token limit (`finish_reason: length`) or filtered is rejected as `PROVIDER_ERROR`. It was still billed, and the daily token counter keeps the pre-call estimate for it.

Prices on the model page: input $0.10, cached input $0.01, output $0.50 per 1M tokens. The largest call the limits allow is 3,000 input plus 800 output tokens, about $0.0007. One hundred of them a day is about $0.07, so $5 lasts at least 70 days at the daily maximum. The measured prompts of the 26 anomalies in the demo estimate 1,397 to 1,819 input tokens.

## Environment variables

Set them in your shell or in a git-ignored env file. Only these are read.

| Variable | Initial target | Meaning |
|---|---|---|
| `AI_MODE` | `real` | `deterministic` (default), `simulated`, `real` |
| `AI_REAL_PROVIDER_ENABLED` | `true` | Must be exactly `true` |
| `FISCALBRIDGE_LLM_BASE_URL` | `https://api.openai.com/v1` | `https` only. Plain `http` is accepted for loopback addresses (tests) |
| `FISCALBRIDGE_LLM_MODEL` | `gpt-6-luna` | Model id |
| `FISCALBRIDGE_LLM_API_KEY` | secret | Never in a file under version control, a chat, a log or a report |
| `AI_REASONING_EFFORT` | `none` | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, or `default` (send nothing, for a model with no such parameter). A GPT-6 model that rejects `none` needs `low` |
| `AI_RESPONSE_FORMAT` | `json_schema` | `json_schema` (strict Structured Outputs) or `json_object` (plain JSON mode). Switch to `json_object` only if the first call fails with `HTTP_400` and `AI_REASONING_EFFORT=low` did not fix it |
| `AI_MAX_OUTPUT_TOKENS` | `800` | Billed output per call, reasoning included. 1 to 8192 |
| `AI_MAX_INPUT_TOKENS` | `3000` | Estimated input per call. 1 to 27000 |
| `AI_TIMEOUT_MS` | `15000` | Time to wait for the model |
| `AI_SESSION_MAX_CALLS` | `10` | Provider calls per Demo_Session. 1 to 1000 |
| `AI_GLOBAL_DAILY_CALLS` | `100` | Calls per UTC day, all sessions together |
| `AI_GLOBAL_MAX_CONCURRENT` | `2` | Calls in flight at once |
| `AI_GLOBAL_CALLS_PER_MINUTE` | `10` | Calls in any 60-second window |
| `AI_GLOBAL_DAILY_TOKENS` | `380000` | 100 calls x (3000 + 800). Counts the provider's reported usage, or the estimate when none is reported |

A variable that is set but not a valid number in range keeps real mode **off** (the app falls back to deterministic and logs a code such as `AI_SESSION_MAX_CALLS_INVALID`). A typo cannot loosen a limit. Every `AI_GLOBAL_*` value is required.

## Limits: what they do and what they do not

All counters live in the memory of one Node.js process.

| Limit | Enforced where | Effective against |
|---|---|---|
| 100 calls a day | Global limiter, checked and counted in one synchronous step | Parallel requests, new sessions, retries. A failed or timed-out call still counts |
| 10 calls per session | Session quota, counted atomically before the call | A burst of parallel requests on one session (tested: 20 in parallel, quota 10, 10 calls) |
| 2 at a time | Global limiter. The slot frees when the provider call settles | Parallel requests. The extra ones get the deterministic explanation at once and use no session quota |
| 800 output tokens | `max_completion_tokens` on the request | Long answers and reasoning |
| 3,000 input tokens | Estimate (characters / 3, above the usual 4) before any reservation | Large anomalies. They get `AI_INPUT_TOO_LARGE` and no call |
| Explanation cache | Per session, keyed by evidence, provider, model, prompt version | Repeated clicks: a cache hit makes no call and uses no quota |
| 5 explanation requests a minute | HTTP layer, per session | Click floods |
| 30 new sessions a minute | HTTP layer, whole process | Session creation to reset the per-session quota. The daily cap does not depend on sessions |
| No automatic retries | The adapter calls once | A provider outage cannot multiply calls |

Limitations you must know:

- **A restart resets every counter.** Restarting the process (or the container) gives the demo a fresh 100 calls. The counters are a safety net, not a financial limit. Set a monthly spending limit of USD 5 in the OpenAI console as the real ceiling.
- **One process only.** Two containers each have their own counters.
- **The day is UTC.** The 100 calls reset at 00:00 UTC.
- **The token counter is an estimate.** Provider-reported usage replaces it when present. A rejected answer is not reported, so its estimate stays.
- **The daily cap is shared.** Ten visitors using their 10 calls each use the whole day. Later visitors get the deterministic explanation with `AI_GLOBAL_LIMIT_REACHED`.
- **The provider's own limits and outages** also produce `PROVIDER_ERROR` and the deterministic explanation.

## Data policy: synthetic data only

A run may reach the model only when its bank file and ledger file are byte-identical to the committed `public/samples/bank.csv` and `public/samples/ledger.csv` (compared by SHA-256) and its Account_Scope_ID is `DEMO-ACC-001`. Anything a visitor imports, even one changed character, or the same samples under another account scope, gets the deterministic explanation with `AI_DATA_NOT_AUTHORIZED`, and nothing is sent. The check runs before the cache, the limits and the quota. If the sample files cannot be read, nothing is authorized.

What is sent for an authorized run: the anomaly type, rule id, the evidence fields, decimal renderings of its amounts, Movement_IDs and statuses, and imported text fields (reference, description) cut to 200 characters inside untrusted-data delimiters. Not sent: the session id, the anomaly id, Original_Values, other matches, the API key or any configuration.

## What the screen shows

| Situation | Label | Extra |
|---|---|---|
| Real model answered and passed validation | `AI-generated` (blue, sparkle) | Banner on every page: real AI, external model, imported data never sent |
| Mock provider (`AI_MODE=simulated`) | `Simulated AI (mock provider)` (violet, flask) | "Simulated AI" banner on every page |
| Any fallback | `Deterministic` (grey) | An amber "Fallback" box with the reason in words and its code |

Fallback codes: `PROVIDER_ERROR`, `PROVIDER_TIMEOUT`, `SCHEMA_INVALID`, `CITATION_INVALID`, `REVIEW_ACTION_INVALID`, `EVIDENCE_MISMATCH`, `UNSUPPORTED_AMOUNT`, `AI_QUOTA_EXCEEDED`, `AI_GLOBAL_LIMIT_REACHED`, `AI_DATA_NOT_AUTHORIZED`, `AI_INPUT_TOO_LARGE`.

## Controlled real test, local

Run these in PowerShell from the repository root. The key is typed into a hidden prompt, held only in this shell's environment, and never written to disk.

```powershell
npm ci
npm run build

# Hidden prompt: nothing is echoed or saved to history.
$secure = Read-Host "OpenAI API key" -AsSecureString
$env:FISCALBRIDGE_LLM_API_KEY = [System.Net.NetworkCredential]::new("", $secure).Password
Remove-Variable secure

$env:AI_MODE = "real"
$env:AI_REAL_PROVIDER_ENABLED = "true"
$env:FISCALBRIDGE_LLM_BASE_URL = "https://api.openai.com/v1"
$env:FISCALBRIDGE_LLM_MODEL = "gpt-6-luna"
# Test-sized limits: at most 3 provider calls in this run.
$env:AI_GLOBAL_DAILY_CALLS = "3"
$env:AI_SESSION_MAX_CALLS = "3"
$env:AI_GLOBAL_MAX_CONCURRENT = "2"
$env:AI_GLOBAL_CALLS_PER_MINUTE = "10"
$env:AI_GLOBAL_DAILY_TOKENS = "11400"
$env:AI_MAX_OUTPUT_TOKENS = "800"
$env:AI_MAX_INPUT_TOKENS = "3000"

npm run start --workspace=apps/web
```

In a second PowerShell window (it needs no key):

```powershell
node scripts/ai-real-smoke.mjs                 # one explanation: one billable call
node scripts/ai-real-smoke.mjs --count 3       # up to three, for different anomalies
```

Success is `source=AI fallback=none` and exit code 0. You can also open http://127.0.0.1:3000, choose **Try instant demo**, open an anomaly and press **Explain this anomaly**. The page shows the "Real AI" banner and the `AI-generated` label.

When you are done, close the server window and clear the key from the shell: `Remove-Item Env:FISCALBRIDGE_LLM_API_KEY`.

If the first call falls back with `PROVIDER_ERROR`, read the server window. It prints one line per failed call, for example `{"level":"warn","action":"call_provider","code":"PROVIDER_CALL_FAILED","outcomeCode":"HTTP_400"}`. The reason is a status class or a fixed word and never carries the provider's message, the prompt or the key:

| `outcomeCode` | Meaning | What to do |
|---|---|---|
| `HTTP_401`, `HTTP_403` | Key rejected, or the project may not use the model | Check the key and the project in the OpenAI console |
| `HTTP_404` | Wrong base URL or model id | Check `FISCALBRIDGE_LLM_BASE_URL` and `FISCALBRIDGE_LLM_MODEL` |
| `HTTP_429` | Provider rate limit or no credit | Check usage and credit in the console |
| `HTTP_400` | The request has a parameter or schema detail this model rejects | Run again with `$env:AI_REASONING_EFFORT = "low"`. If it repeats, run with `$env:AI_RESPONSE_FORMAT = "json_object"`. If it still repeats, read the error in the console and tell the maintainer. Do not retry in a loop: every attempt that reaches the provider counts against the session and daily limits |
| `HTTP_5XX`, `NETWORK_ERROR` | Provider outage or no route | Try again later |
| `OUTPUT_TRUNCATED` | The answer hit the 800-token cap (billed) | Check that `AI_REASONING_EFFORT` is `none` |
| `OUTPUT_UNUSABLE`, `BODY_INVALID` | Tool call, refusal, filtered or malformed answer | Report it to the maintainer |
| `ABORTED` | Timeout or cancel | Try again; raise `AI_TIMEOUT_MS` if it repeats |

`NETWORK_ERROR` within a fraction of a second, while `curl` reaches the provider, usually means that antivirus or a corporate proxy inspects HTTPS with its own root certificate. Windows trusts that root, but Node.js uses its own CA list. Start the server with `$env:NODE_USE_SYSTEM_CA = "1"` so Node.js also trusts the Windows certificate store. TLS validation stays on. Never set `NODE_TLS_REJECT_UNAUTHORIZED`.

A call that reaches the model but whose answer fails validation falls back with the code on screen (`SCHEMA_INVALID`, `EVIDENCE_MISMATCH`, `UNSUPPORTED_AMOUNT` and so on). The server also prints one line with the category of the first failed check, for example `{"level":"warn","action":"validate_explanation","code":"AI_RESPONSE_REJECTED","outcomeCode":"FACT_CURRENCY_MOVEMENT_CURRENCY"}`. For `EVIDENCE_MISMATCH` the category is `ANOMALY_TYPE_MISMATCH`, `RULE_ID_MISMATCH`, `FACT_UNKNOWN_<SCOPE>_<FIELD>` (a fact the Evidence does not hold), `FACT_CURRENCY_<SCOPE>_<FIELD>`, `FACT_VALUE_<SCOPE>_<FIELD>` or `STATUS_NOT_HELD_<STATUS>` (a status named in the text that no Evidence movement has). It carries field and status names only, never a value.

## Owner-run real test (evidence supplied by the owner)

On 2026-12-04 the owner ran the controlled local test above with model `gpt-6-luna`, the owner's own key and test-sized limits, and reported this output of `node scripts/ai-real-smoke.mjs`:

```
Amount_Difference: source=AI fallback=none summaryChars=292 facts=9 (5.1 s)
1 of 1 explanations came from the real model.
```

The explanation passed every validator check (schema, citations, Review_Actions, evidence, amounts). This is the owner's report of a single call on the owner's machine. The development agent did not make or observe the call, and no test in this repository calls a provider. Every automated test and every recorded verify run uses the deterministic explainer, the Mock_LLM_Provider ("Simulated AI") or a local stub server. Two fixes made before this call succeeded: Node.js trusting the Windows certificate store (`NODE_USE_SYSTEM_CA=1`, see above), and the prompt rules for `currency` on non-amount facts and for status names (FB-AI-FIX-02).

## Controlled real test, Docker

`compose.ai-real.yaml` is the only compose file that switches real AI on. It takes the key from your shell when the container starts. Never use `--build-arg`, never put the key in `compose.yaml`, never run `docker compose config` and paste the output (it prints the key), and remember that anyone who can run `docker inspect` here can read the container's variables.

```powershell
$secure = Read-Host "OpenAI API key" -AsSecureString
$env:FISCALBRIDGE_LLM_API_KEY = [System.Net.NetworkCredential]::new("", $secure).Password
Remove-Variable secure
$env:FISCALBRIDGE_LLM_BASE_URL = "https://api.openai.com/v1"
$env:FISCALBRIDGE_LLM_MODEL = "gpt-6-luna"
# Test-sized limits for this run (the file defaults to 100 calls a day and 10 per session).
$env:AI_GLOBAL_DAILY_CALLS = "3"
$env:AI_SESSION_MAX_CALLS = "3"
$env:AI_GLOBAL_DAILY_TOKENS = "11400"

docker compose -f compose.yaml -f compose.ai-real.yaml up --build -d
docker compose -f compose.yaml -f compose.ai-real.yaml ps         # wait for "healthy"
node scripts/ai-real-smoke.mjs                                    # the app is on http://127.0.0.1:3000

docker compose -f compose.yaml -f compose.ai-real.yaml down
Remove-Item Env:FISCALBRIDGE_LLM_API_KEY
```

If a variable is missing, `docker compose` stops with the message naming it, so the service never starts with an empty key. The image holds no key: the image history and layers contain only the three non-secret defaults `AI_MODE=deterministic`, `AI_REAL_PROVIDER_ENABLED=false`.

## Before a public deployment

- Set the monthly spending limit in the OpenAI console.
- Run the full gate: `npm ci`, then `npm run verify`. Real AI changes the explanation path, so the Playwright and Docker checks matter.
- Keep the API key out of the repository, images, logs and reports: `npm run scan:secrets`.
- Decide what happens when the daily cap is gone (visitors see the deterministic explanation and the fallback box) and whether a restart should be allowed to reset it.
