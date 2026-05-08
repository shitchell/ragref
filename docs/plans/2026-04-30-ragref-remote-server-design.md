# ragref remote server — design (v0.2)

**Status:** Design — awaiting approval.
**Author:** Shaun + Claude, 2026-04-30.
**Target host:** devops.trinoor.com.

---

## Goal

Let a team share one ragref instance. SSOT lives on a server. Teammates
use the same `ragref` CLI and any MCP-aware agent (Claude Desktop, Claude
Code, etc.) against that shared instance. No local DB sync today;
ingestion happens server-side only.

## Non-goals (v0.2)

- Local cache / offline mode — see `NOTES.md` ("Local cache hybrid").
- Scoped per-user tokens — single shared token; design accommodates
  scopes as a near-future flex point (`NOTES.md` "Token scopes").
- Multi-tenant / per-user collections — one DB, one team.
- TLS termination inside ragref — handled by reverse proxy.
- Web UI.

---

## Decisions

### D1. Transport: Streamable HTTP MCP (SDK 1.x)

The MCP SDK already speaks Streamable HTTP. We expose a single endpoint
(e.g., `POST /mcp`) that handles MCP requests; the SDK manages session
state and SSE upgrades for streaming responses.

**Rationale:** keeps server-side a single binary that's both an MCP
endpoint and (see D2) a REST endpoint. Avoids reinventing transport.

### D2. Parallel REST API for the CLI

The MCP transport is for agents. The `ragref` CLI gets a REST surface
that mirrors the local commands (`/v1/search`, `/v1/ingest`,
`/v1/refs/:id`, `/v1/examples/:id`, `/v1/show/:id`, `/v1/admin/...`).

**Rationale:** keeps CLI behavior identical local-vs-remote; clients
only swap the dispatch layer. Avoids forcing the CLI through MCP just
for parity.

### D3. Auth: single shared bearer token, scope-aware shape

`Authorization: Bearer <token>` on every HTTP request. Server reads token
from env (`RAGREF_AUTH_TOKEN`) or file (`/etc/ragref/token`). Middleware
attaches a `caller = { scopes: ['read','ingest','admin'] }` to the
request. Every handler asserts the scope it needs.

When we go to multi-token scoped (post-v0.2), only the middleware
changes — handlers stay put.

**Rationale:** zero ops cost today; one-line flex point tomorrow.

### D4. Client config — remote is sticky, not per-invocation

Extend `~/.config/ragref/config.yaml`:

```yaml
remote:
  enabled: true
  url: https://ragref.devops.trinoor.com
  token: ${RAGREF_AUTH_TOKEN}    # env interpolation
  timeout_ms: 15000
```

CLI flags `--remote <url>`, `--token <t>`, and `--local` override per
invocation. `ragref config remote set <url>` and `ragref config remote
clear` make setup a one-liner.

**Rationale:** "configurable so you don't pass `--remote` every time"
is the explicit ask.

### D5. Ingestion: SSOT — server-side only

Clients call `POST /v1/ingest` with a *source description*, not file
bytes:

- `{ "type": "url", "url": "https://...", "collection": "..." }`
- `{ "type": "git", "repo": "...", "ref": "...", "paths": [...] }`
- `{ "type": "upload", "files": [...] }` *(stretch — multipart upload)*

The server fetches/clones, runs the existing ingest pipeline, embeds
locally (D6), and writes to the DB. Clients get back a job/run ID and
can poll status.

**Rationale:** SSOT means one machine writes. Embeddings are expensive
to redo per-client. URL/git ingestion covers ~all current use cases
without inventing upload protocol semantics.

### D6. Embedding model lives on the server

`@huggingface/transformers` runs in the server process. Model weights
download once into `/u02/ragref/models/`. Clients never touch
embeddings.

**Rationale:** big win for laptops (no GPU/model-download tax); aligns
with SSOT.

### D7. Reverse proxy handles TLS

Caddy or nginx in front of ragref. ragref binds to `127.0.0.1:8080` by
default; proxy exposes `https://ragref.devops.trinoor.com/`.

**Rationale:** TLS, HTTP/2, cert renewal are solved problems —
shouldn't be in ragref.

---

## Server CLI surface

```sh
ragref serve \
  --host 127.0.0.1 \
  --port 8080 \
  --db /u02/ragref/ragref.db \
  --token-env RAGREF_AUTH_TOKEN \
  [--token-file /etc/ragref/token] \
  [--log-level info]
```

Health: `GET /healthz` (unauthenticated, returns DB + model status).

---

## REST endpoints (v1)

All require `Authorization: Bearer <token>` except `/healthz`.

| Method | Path | Scope | Notes |
|--------|------|-------|-------|
| GET    | `/healthz`                       | —      | DB ok, model loaded, version |
| POST   | `/v1/search`                     | read   | body: `{ query, k?, collection?, mode? }` |
| GET    | `/v1/refs/:id`                   | read   | |
| GET    | `/v1/examples/:id`               | read   | |
| GET    | `/v1/show/:id`                   | read   | |
| GET    | `/v1/collections`                | read   | |
| POST   | `/v1/ingest`                     | ingest | returns `{ run_id }` |
| GET    | `/v1/ingest/:run_id`             | ingest | poll status |
| POST   | `/v1/admin/re-embed`             | admin  | |
| POST   | `/v1/admin/versions/:entity_id`  | admin  | |
| POST   | `/mcp`                           | read*  | MCP Streamable HTTP; tools assert scope individually |

Errors: RFC 7807 problem+json. 401 on missing/invalid token. 403 on
scope mismatch. 429 reserved (no rate limit v0.2).

---

## Client dispatch layer

A new `src/client/dispatch.ts` decides per-command:

```ts
if (config.remote?.enabled && !flags.local) {
  return remoteCall(command, args);
}
return localCall(command, args);
```

`remoteCall` is a thin `fetch` wrapper that maps CLI args → REST body
and prints results identically to local. The MCP server reuses the
same handler functions internally — REST and MCP stay in lockstep.

---

## Deployment plan (devops.trinoor.com)

1. **systemd unit** `ragref.service`:
   - `User=ragref`, `Group=ragref`
   - `EnvironmentFile=/etc/ragref/env` (holds `RAGREF_AUTH_TOKEN`)
   - `ExecStart=/usr/bin/node /opt/ragref/dist/cli/index.js serve --port 8080 --db /u02/ragref/ragref.db`
   - `Restart=on-failure`
2. **Caddy block** for `ragref.devops.trinoor.com` → `127.0.0.1:8080`,
   automatic TLS via internal CA or Let's Encrypt.
3. **Initial DB**: rsync existing `~/.config/ragref/ragref.db` from
   Shaun's laptop to `/u02/ragref/ragref.db` (chown ragref:ragref).
   Persistent state lives under `/u02/` on devops.trinoor.com — never
   under home directories.
4. **Token**: `openssl rand -hex 32 > /etc/ragref/token`, distribute
   out-of-band (1Password / Slack DM).
5. **Smoke test**: `curl -H "Authorization: Bearer $T" https://ragref.devops.trinoor.com/healthz`.

---

## Phased delivery

> **Phase A — DELIVERED** (2026-04-30, branch `feature/remote-server`).
> Server skeleton, bearer auth with scope-aware shape, read endpoints
> (`/healthz`, `/v1/search`, `/v1/refs/:id`, `/v1/examples/:id`,
> `/v1/show/:id`, `/v1/collections`), `ragref serve` CLI, and
> `src/client/dispatch.ts` wiring read commands through local-or-remote.
> PR: https://github.com/shitchell/ragref/pull/1.
>
> CLI read surface: `show <id>` is the canonical read-by-id command (it
> detects entity type from the ID prefix). The typed `/v1/refs/:id` and
> `/v1/examples/:id` endpoints exist for typed-agent clients (MCP,
> third-party) — there are no `ref get` / `example get` subcommands.

- **Phase A** — server skeleton + auth + read endpoints + CLI client
  read dispatch. Demoable with the existing DB; teammates can search.
- **Phase B** — ingest endpoints (URL + git source). Server-side
  pipeline already exists; mostly wiring + run-status polling.
- **Phase C** — admin endpoints + `ragref config remote ...` ergonomics.
- **Phase D** — MCP Streamable HTTP transport. Reuses the same handler
  layer.
- **Phase E** — deploy on devops.trinoor.com; document `team-setup.md`.

Each phase lands behind tests; v0.2 ships when E is green.

---

## Risks & open questions

- **Concurrent ingest** — can the pipeline handle two `POST /v1/ingest`
  in flight? Probably needs a lightweight job queue (single-worker is
  fine for a small team).
- **Model startup time** — first request after process start may stall
  while transformers loads. Pre-warm in `serve` startup.
- **Backups** — DB lives on one box. Add nightly `sqlite3 .backup`
  cron in the deploy task; out of scope for the code.
- **Streaming search** — MCP Streamable HTTP supports partial results;
  REST doesn't today. Keep REST one-shot for v0.2.
- **CORS** — server is back-end-only; deny by default.

---

## Approval gate

Sign off on D1–D7 + the phased plan before any code lands. Once
approved, Phase A starts on a `feature/remote-server` branch in this
repo.
