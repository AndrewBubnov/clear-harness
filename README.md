[![CI](https://github.com/AndrewBubnov/clear-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewBubnov/clear-harness/actions/workflows/ci.yml)

# clear-harness

A minimal, readable **agent harness** built to learn how agentic mode works:
a thin React panel talks to a local Node agent server, which owns the whole
loop — model calls, tool execution, permissions, and BYOK key storage.
The model only _proposes_ tool calls; the server executes them,
gates writes behind human approval, and streams every event (text,
reasoning, tool calls, approvals) back to the browser over SSE.

> Evolved from `ai-connect`, a simple browser chat client. The legacy
> module still lives in `src/lib/ai` (see "Legacy" below) but is no longer
> rendered.

## Quick start

```bash
cp .env.example .env   # then fill in AGENT_MASTER_KEY + AGENT_OWNER_PASSWORD
npm install
npm run dev:all        # agent server (:3002) + Vite dev server, together
```

Generate the master key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Open the `Local:` URL printed by Vite (5173, or the next free port),
sign in as `owner`, store a provider key in the panel (provider
`openrouter` with default model `meta/muse-ember-1.1:free` works out of
the box), pick a workspace, and run a prompt.

Separately, if you prefer: `npm run agent` in one terminal, `npm run dev`
in another. Vite proxies `/agent-api` → `http://localhost:3002`.

## How it works

```
Browser (thin client)                    Agent server (Node, :3002)              LLM provider
─────────────────────                    ────────────────────────              ────────────
login, store key (once) ───────────────► AuthService + VaultService
prompt ────────────────────────────────► POST /runs ─► AgentRuntime loop ──────► streaming turn
EventSource ◄── SSE events ────────────  policy → approval? → FsTools (fs)        (tool_calls)
Approve / Deny ────────────────────────► decision recorded server-side
```

- **Auth** (`services/AuthService.ts`) — single owner, scrypt password
  hashing, opaque session tokens stored only as SHA-256 hashes, HttpOnly
  cookies, per-session CSRF tokens, Origin checks on mutations.
- **Key vault** (`services/VaultService.ts`) — BYOK keys are encrypted at
  rest with envelope encryption (per-key DEK wrapped by a KEK from
  `AGENT_MASTER_KEY`), stored in SQLite. The API only ever returns masked
  metadata (`openrouter ••••680f`); plaintext exists in memory solely
  inside the provider adapter for one request. Keys are owner-scoped per
  provider and never logged.
- **Agent loop** (`services/AgentRuntime.ts`) — normalized conversation →
  streaming model turn → tool calls → policy → (approval) → execute →
  tool result back to the model. Max steps, cancellation, and token usage
  accounting included. Reasoning deltas (`reasoning_content` /
  `reasoning`) are streamed to the UI as a separate display-only channel.
- **LLM adapters** (`adapters/llm/`) — OpenAI-compatible wire format:
  `openai-compat`, `openrouter`, `glm`, `nvidia`. Gemini/Anthropic
  adapters for the agent runtime are not implemented yet (the factory
  rejects them with a clear error).
- **Tools** (`adapters/tools/`) — `read_file`, `list_dir`, `grep_files`,
  `write_file`, `edit_file`. All paths are jailed to the run's workspace
  (realpath-checked, symlink escapes denied); `.env*`, `.git`,
  `node_modules`, `dist`, and the server's own `agent.db*` files are
  deny-listed (`denyPolicy.ts` — the single source of truth).
- **Permissions** — reads are auto-allowed; writes require approval
  (`AGENT_WRITE_MODE=ask`, the default), or can be `allow`/`deny`.
  Decisions are server-side records; the UI banner is just the surface.
- **Workspaces** — registered server-side via `AGENT_WORKSPACES`
  (JSON in `.env`); the client only ever sees `id` + `name`. The server
  creates missing roots at startup. Default workspace is the repo root.
- **Events** — every run event (started, text/reasoning deltas, tool
  proposed/completed, approval requested/decided, terminal states) is
  persisted and replayable over SSE by `Last-Event-ID`.

The security model in one line: **the client is untrusted and thin; the
server enforces everything** (auth, key custody, path jail, approvals).
The server binds to `127.0.0.1` by default.

## Environment variables

| Variable                    | Purpose                                              |
| --------------------------- | ---------------------------------------------------- |
| `AGENT_MASTER_KEY`          | 32-byte base64/hex KEK for the key vault (required)  |
| `AGENT_OWNER_PASSWORD`      | Bootstraps the owner account on first run            |
| `AGENT_OWNER_USERNAME`      | Default `owner`                                      |
| `AGENT_WORKSPACES`          | JSON array of `{id, name, root}` workspaces          |
| `AGENT_WRITE_MODE`          | `ask` (default) \| `allow` \| `deny` for write tools |
| `AGENT_HOST` / `AGENT_PORT` | Default `127.0.0.1` / `3002`                         |
| `AGENT_DB_PATH`             | Default `server/agent/data/agent.db` (gitignored)    |
| `AGENT_SECURE_COOKIES`      | `1` behind HTTPS                                     |

Legacy gateway keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, ...) are only
used by the old gateway (see below).

## Scripts

| Script                     | What it does                                                            |
| -------------------------- | ----------------------------------------------------------------------- |
| `npm run dev:all`          | Agent server + Vite together (concurrently)                             |
| `npm run dev`              | Vite dev server only (proxies `/agent-api` → `:3002`, `/api` → `:3001`) |
| `npm run agent`            | Agent server only (`server/agent/src/main.ts`, Node ≥22 type-stripping) |
| `npm test`                 | Vitest: crypto, vault, auth, HTTP/SSE, runtime, tools, client reducer   |
| `npm run lint`             | ESLint                                                                  |
| `npm run typecheck:server` | `tsc` over `server/agent`                                               |
| `npm run build`            | Frontend production build                                               |
| `npm run format`           | Prettier                                                                |

Quality gates: lint runs on commit (husky pre-commit), tests on push to
master (pre-push) and in CI (`.github/workflows/ci.yml`: lint + tests +
build).

## Project layout

```
src/
  App.tsx                  — renders the agent panel only
  components/
    AgentPanel.tsx         — thin composition: session + sections
    agent/                 — AgentLoginForm, AgentKeysSection, AgentRunSection
  lib/
    agent/                 — client protocol: api.ts, types.ts (reducer),
                             useAgentSession, useProviderKeys,
                             useWorkspaces, useAgentRun (EventSource)
    ai/                    — LEGACY simple chat module (not rendered)
server/
  agent/                   — the harness (ports & adapters, see below)
    src/domain.ts          — types only
    src/ports.ts           — every interface the core depends on
    src/services/          — AuthService, VaultService, AgentRuntime,
                             AgentRunService, policy, realtime primitives
    src/adapters/          — crypto (NodeEnvelopeCipher, scrypt),
                             persistence (SQLite), http (routes + SSE),
                             llm (OpenAI-compat), tools (fs + denyPolicy)
    src/composition.ts     — the only place concrete adapters are wired
    src/main.ts            — env config + HTTP server on 127.0.0.1:3002
    tests/                 — crypto, vault, auth, http, runtime, tools, llm
  gateway.mjs              — LEGACY zero-dependency chat gateway (:3001)
api/ai.js                  — LEGACY gateway as a Vercel serverless function
```

Dependency inversion is literal here: services depend on `ports.ts`
interfaces; SQLite/`node:crypto`/HTTP/provider-SDKs are interchangeable
adapters. The `ownerId` scoping in repositories and the cipher port are
designed so the single-owner local server can grow into multi-user
(Postgres/KMS/OIDC) by swapping adapters, not rewrites.

## Legacy: simple chat module (`src/lib/ai`)

The original `ai-connect` module exposes `AiModel { generate, stream }`
(text in, text out) over direct BYOK calls (`apiKey` auth with per-provider
header formats) or the `/api/ai` gateway. It is kept for reference and
still tested, but the app no longer renders it. Gateway usage:

```bash
GLM_API_KEY=... node server/gateway.mjs   # :3001, Vite proxies /api
```

## Limitations & roadmap

- **No shell tool yet** — deliberately. Planned as a separate `exec`-risk
  tool: `execFile` allowlist on the host first, Docker sandbox (workspace
  bind-mount only, no network, scrubbed env, resource limits) as the
  hardened variant.
- **Agent LLM adapters**: OpenAI-compatible family only so far.
- **Single owner, single process**: approval waiters and SSE fan-out are
  in-memory; a server restart loses in-flight runs (their events persist
  in SQLite, but runs do not resume).
- Prompt-injection note: file/tool contents are returned to the model as
  tool results — untrusted input by design; containment comes from jail +
  approvals + no shell, not from trusting the model.
