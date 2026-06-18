# subproxy

A minimal, **single-user, localhost-only** OpenAI-compatible proxy that serves
requests through an existing Codex / ChatGPT OAuth login instead of a platform
API key. Any OpenAI-compatible client (Aider, Cline, scripts) can point at it.

> ⚠️ **Security & terms**
> - The Codex `auth.json` this proxy reads is **password-equivalent**. The
>   server binds to `127.0.0.1` only — never `0.0.0.0`, never a LAN/public host.
> - Tokens are never logged. Treat any in-memory token as a secret.
> - Repackaging subscription quota as an API likely violates the provider's
>   terms. This is for **personal experimentation only** — do not pool tokens or
>   run it as a service.

## Requirements

- Node 24+ and pnpm
- A completed `codex login` (ChatGPT OAuth) so `~/.codex/auth.json` exists with
  `auth_mode: "chatgpt"` and `tokens.access_token` populated.

## Run

```bash
pnpm install
pnpm dev          # tsx watch
# or
pnpm start
```

The server listens on `http://127.0.0.1:11434` by default.

## Endpoints

- `POST /v1/chat/completions` — streaming (`stream: true`) and non-streaming.
- `GET  /v1/models` — configured model aliases.
- `GET  /health` — `{ "status": "ok" }`.

```bash
curl http://127.0.0.1:11434/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5-codex","messages":[{"role":"user","content":"hi"}]}'
```

## Examples

`examples/tool-calling.ts` runs a full tool-calling round-trip (request →
`tool_calls` → execute locally → feed result back → final answer):

```bash
pnpm dev                                     # in one shell
node --import tsx examples/tool-calling.ts    # in another
# SUBPROXY_URL, MODEL, and PROXY_API_KEY are honored via env.
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `11434` | Listen port (host is always `127.0.0.1`). |
| `CODEX_HOME` | `~/.codex` | Directory holding `auth.json`. |
| `--oauth-file=<path>` | — | Explicit `auth.json` path (overrides `CODEX_HOME`). |
| `PROXY_API_KEY` | unset | If set, required as `Authorization: Bearer <key>` on `/v1/*`. |
| `CODEX_INSTRUCTIONS` | `codex` | `codex` = per-model Codex prompt · `general` = neutral non-coding prompt · `off` = omit (rejected by upstream). |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error`. Token values are never logged. |

## Credentials

The proxy reads `auth.json` (resolved as `--oauth-file` → `$CODEX_HOME/auth.json`
→ `~/.codex/auth.json`). On a `401` from upstream it re-reads the file (Codex
refreshes tokens back to disk). If keyring storage is in use, set
`cli_auth_credentials_store = "file"` in Codex so a file exists to read.

## Status

All milestones implemented and verified against a **mock Codex upstream**
(request translation, headers, SSE parsing, tool calls both directions, 401
reload-and-retry, 429/5xx mapping): M0 skeleton · M1 credentials · M2
non-streaming · M3 streaming · M4 refresh/errors · M5 tools · M6 backend
interface.

**Confirmed working against the live `chatgpt.com` endpoint** (2026-06-15, with
the `instructions` block on). To smoke-test the real path:

```bash
codex login                 # ChatGPT OAuth → ~/.codex/auth.json
pnpm dev                    # BACKEND defaults to codex
curl http://127.0.0.1:11434/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5-codex","messages":[{"role":"user","content":"say hi"}]}'
```

Set `BACKEND=echo` to run the offline echo backend (no credentials needed).

### Protocol notes (reverse-checked against openai/codex source)

- Endpoint: `POST https://chatgpt.com/backend-api/codex/responses`, SSE.
- Headers: `Authorization: Bearer`, `ChatGPT-Account-ID`, `originator: codex_cli_rs`,
  `version`, `User-Agent`, `Accept: text/event-stream`, `session-id`/`thread-id`.
  No `OpenAI-Beta` on the HTTP path.
- Body constants: `store:false`, `stream:true`, `tool_choice:"auto"`, the Codex
  base instructions in `instructions` (bundled in `src/backends/prompts/`).
  **The `instructions` block is required but its content is not validated to be
  Codex-specific** — confirmed against the live endpoint (2026-06-15): omitting it
  is rejected, but a neutral non-coding prompt (`CODEX_INSTRUCTIONS=general`) is
  accepted and the model responds as a general assistant. `off` exists only for
  re-testing if the upstream ever relaxes the presence requirement.
- SSE in: `response.output_text.delta`, `response.output_item.{added,done}`,
  `response.function_call_arguments.delta`, `response.completed` (usage),
  `response.failed`/`response.incomplete`.
- `CODEX_VERSION` (default `0.139.0`) and `CODEX_BASE_URL` are overridable if the
  upstream drifts.
