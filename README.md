# ragref

RAG + vector-based code and documentation reference CLI, with MCP server support.

Stores ingested docs in a local SQLite + sqlite-vec database (default: `~/.config/ragref/ragref.db`) and exposes search/inspect commands plus an MCP server for agent integration.

## Install

```sh
npm install -g @shitchell/ragref
```

Provides two binaries:

- `ragref` — CLI
- `ragref-mcp` — MCP server

## Quick start

```sh
ragref --help
ragref search "your query"
```

Override the database path with `--db <path>`. Configuration lives at `~/.config/ragref/config.yaml`.

## Server mode

ragref can run as an HTTP server so a team shares a single SSOT database. Phase A delivers read endpoints; ingest/admin endpoints land in later phases (see `docs/plans/2026-04-30-ragref-remote-server-design.md`).

Start the server:

```sh
export RAGREF_AUTH_TOKEN=$(openssl rand -hex 32)
ragref serve --host 127.0.0.1 --port 8080 --db /path/to/ragref.db
```

Endpoints (all `/v1/*` require `Authorization: Bearer <token>`):

| Method | Path                  | Notes                                  |
|--------|-----------------------|----------------------------------------|
| GET    | `/healthz`            | Unauthenticated; db + version status   |
| POST   | `/v1/search`          | `{ query, k?, collection?, type?, tags?, version? }` |
| GET    | `/v1/refs/:id`        | Single ref                             |
| GET    | `/v1/examples/:id`    | Single example                         |
| GET    | `/v1/show/:id`        | Any entity by id (DOC/REF/EXP/chunk)   |
| GET    | `/v1/collections`     | List collections                       |

Errors are RFC 7807 `application/problem+json`. `401` for missing/invalid
token, `403` when the caller lacks the required scope, `404` for unknown
entities, `405` (with `Allow` header) for wrong method on a known route.

### Pointing the CLI at a remote server

In `~/.config/ragref/config.yaml`:

```yaml
remote:
  enabled: true
  url: https://ragref.devops.trinoor.com
  token: ${RAGREF_AUTH_TOKEN}
  timeout_ms: 15000
```

Read commands (`search`, `show`, `admin collection list`) will dispatch
to the remote server. Override per-invocation with `--remote <url>`,
`--token <t>`, or force local with `--local`.

## License

WTFPL — see [LICENSE](LICENSE).
