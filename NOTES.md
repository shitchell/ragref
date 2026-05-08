# ragref NOTES

Scratchpad for parked ideas, future-flex points, and "we should think about
this eventually" items that don't belong in a design doc yet.

---

## Phase A follow-ups

Identified during PR #1 review. Not blockers; track here so we don't lose
them.

- **Consolidate entity-id → table mapping.** The `id-prefix → table-name`
  switch lives in three places after Phase A: `src/server/index.ts`
  (`handleShow`), `src/client/dispatch.ts` (`dispatchShow` local path),
  and historically `src/cli/show.ts` (now removed). Extract a helper
  in `src/core/entities/by-id.ts` (`getEntityById(id)` → row) so future
  endpoints don't fork it again.

- **Non-read CLI commands silently hit local DB when remote is enabled.**
  When `config.remote.enabled: true`, commands like `ragref ref add`,
  `ragref ingest`, `ragref admin re-embed`, `ragref example update`
  still write to the local DB instead of erroring or routing to the
  server. Acceptable today (Phase A is read-only on the wire) but
  diverges from SSOT. Phase B/C should either (a) hard-error those
  commands when remote is active until the corresponding endpoints
  land, or (b) route them through dispatch as each phase lands.
  Recommended: (a) — explicit failure beats silent divergence.

- **`--log-level` flag on `ragref serve` is parsed but unused.** Wire
  it to a real logger (pino or a tiny console wrapper) when we add
  request access logging.

- **No request access logging on the server.** Useful before deploying
  to devops.trinoor.com — needed for debugging auth failures and for
  audit. Wire alongside the `--log-level` flag above.

- **`stripTrailingSlash` in `src/client/dispatch.ts` only strips one
  slash.** `http://x///` becomes `http://x//`. Trivial, swap for a
  regex (`url.replace(/\/+$/, '')`) when convenient.

- **`handleShow`'s `switch (entityType)` has an unreachable `default`
  branch.** Replace with a `: never` exhaustiveness check so the
  compiler catches new entity types.

- **Dispatch search round-trip test is shallow.** Only asserts
  `Array.isArray`. Should compare local vs remote result content for
  a real parity check (insert a known doc, search, compare top hit).

---

## Local cache hybrid (post-v0.2)

**Status:** parked. v0.2 is remote-only — clients always go to the server.

Once remote is solid, we want some flavor of local-cache hybrid. Open
questions to think through before designing:

- **Purpose: offline-only, or speed?** Pure offline mirror is simple
  (snapshot + manual refresh). Speed-favoring is harder (you'd want
  cache hits to bypass the network even when online, with TTLs or
  invalidation signals from the server).
- **What to cache?** Whole DB snapshot is easy but stale. Per-collection
  is more useful — pull just the collections a teammate cares about.
  Per-query result caching is a different beast (LRU on the client).
- **Refresh model:** pull-on-demand vs scheduled vs push-from-server?
  ETags / `Last-Modified` per collection probably sufficient.
- **Conflict policy:** if local-only ingestion is ever allowed
  (e.g., a teammate ingests a private doc), how does that merge with
  the SSOT? Likely: never auto-merge — local-only collections stay
  local; shared collections are read-only locally.
- **Storage:** reuse `~/.config/ragref/ragref.db` (mode: `local | remote
  | hybrid`)? Or separate `cache.db`? Separate is cleaner — primary
  DB stays a pure SSOT mirror, cache is disposable.
- **CLI surface:** `ragref cache pull <collection>`, `ragref cache
  status`, `ragref cache clear`. `--local-first` flag on search?

Decision criteria for picking the design: how often the team is offline,
and whether remote latency becomes a real complaint. Don't build until
one of those is felt.

---

## Token scopes (post-v0.2)

v0.2 ships with a single shared bearer token (full access). Server is
designed so swapping in scoped tokens later is a localized change:

- Auth middleware already returns a `caller` object with a `scopes`
  field (today: always `['read', 'ingest', 'admin']`).
- Each handler checks `caller.scopes.includes('...')` — those checks
  stay valid when scopes become real.
- Config schema for tokens is a list `[{ token, scopes, label }]`
  with the v0.2 single-token case being syntactic sugar over a
  one-entry list with all scopes.

When we go to scoped: add issuance/rotation tooling, audit logging,
and probably move from env-var-or-file to a tokens table in the DB.
