// src/client/dispatch.ts — local-or-remote command dispatch (design D2/D4)
//
// Read-side commands route through here. If config.remote.enabled and the
// caller hasn't passed --local, we hit the REST endpoint via fetch; otherwise
// we call the existing local function. Local behavior must remain
// byte-identical — callers should compare results, not selectively skip
// fields, when porting a command to the dispatcher.
import type { RagrefConfig } from '../config/schema.js';
import type { SearchResult, EntityTypeFilter } from '../core/search/hybrid.js';
import type { RefEntity } from '../core/entities/refs.js';
import type { ExampleEntity } from '../core/entities/examples.js';
import type { CollectionSummary } from '../core/admin/collections.js';

export interface DispatchContext {
  config: RagrefConfig;
  /** --remote <url> override (takes precedence over config.remote.url). */
  remoteOverride?: string | undefined;
  /** --token <t> override (takes precedence over config.remote.token). */
  tokenOverride?: string | undefined;
  /** --local forces local execution. */
  forceLocal?: boolean;
}

export interface ResolvedRemote {
  url: string;
  token: string;
  timeoutMs: number;
}

/**
 * Decide whether dispatch should hit the remote server. Returns the resolved
 * remote settings or null when local execution should be used.
 */
export function resolveRemote(ctx: DispatchContext): ResolvedRemote | null {
  if (ctx.forceLocal === true) return null;

  const cfg = ctx.config.remote;
  const url = ctx.remoteOverride ?? cfg.url;
  const token = ctx.tokenOverride ?? cfg.token;

  // Per-invocation --remote/--token always activates remote dispatch even
  // when config.remote.enabled is false (matches the "override per
  // invocation" wording in design D4).
  const hasOverride =
    ctx.remoteOverride !== undefined || ctx.tokenOverride !== undefined;
  const enabled = cfg.enabled || hasOverride;

  if (!enabled) return null;
  if (url.length === 0) return null;
  if (token.length === 0) return null;

  return { url: stripTrailingSlash(url), token, timeoutMs: cfg.timeout_ms };
}

function stripTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * Thin fetch wrapper. Throws on non-2xx with the problem+json body when
 * available, so callers can show a meaningful message.
 */
async function remoteFetch<T>(
  remote: ResolvedRemote,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), remote.timeoutMs);
  try {
    const res = await fetch(`${remote.url}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${remote.token}`,
        Accept: 'application/json',
        ...(init.headers ?? {}),
      },
      signal: ac.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      let detail = body;
      try {
        const parsed = JSON.parse(body) as { detail?: string; title?: string };
        detail = parsed.detail ?? parsed.title ?? body;
      } catch {
        /* keep raw body */
      }
      throw new Error(`remote ${String(res.status)}: ${detail}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ── Dispatched commands ────────────────────────────────────────────

export interface SearchArgs {
  query: string;
  limit: number;
  collection?: string | undefined;
  typeFilter?: EntityTypeFilter | undefined;
  tags?: string[] | undefined;
  version?: string | undefined;
}

export async function dispatchSearch(
  ctx: DispatchContext,
  args: SearchArgs,
): Promise<SearchResult[]> {
  const remote = resolveRemote(ctx);
  if (remote !== null) {
    const body: Record<string, unknown> = {
      query: args.query,
      k: args.limit,
    };
    if (args.collection !== undefined) body['collection'] = args.collection;
    if (args.typeFilter !== undefined) body['type'] = args.typeFilter;
    if (args.tags !== undefined) body['tags'] = args.tags;
    if (args.version !== undefined) body['version'] = args.version;

    const json = await remoteFetch<{ results: SearchResult[] }>(remote, '/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return json.results;
  }

  // Local path — same call as src/cli/search.ts.
  const { hybridSearch } = await import('../core/search/hybrid.js');
  return hybridSearch({
    query: args.query,
    limit: args.limit,
    searchConfig: ctx.config.search,
    displayConfig: ctx.config.display,
    collectionFilter: args.collection,
    typeFilter: args.typeFilter,
    tagFilter: args.tags,
    queryVersion: args.version,
    summariesConfig: ctx.config.summaries,
  });
}

export async function dispatchGetRef(
  ctx: DispatchContext,
  id: string,
): Promise<RefEntity | null> {
  const remote = resolveRemote(ctx);
  if (remote !== null) {
    try {
      return await remoteFetch<RefEntity>(remote, `/v1/refs/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('remote 404')) {
        return null;
      }
      throw err;
    }
  }
  const { getRef } = await import('../core/entities/refs.js');
  return getRef(id);
}

export async function dispatchGetExample(
  ctx: DispatchContext,
  id: string,
): Promise<ExampleEntity | null> {
  const remote = resolveRemote(ctx);
  if (remote !== null) {
    try {
      return await remoteFetch<ExampleEntity>(
        remote,
        `/v1/examples/${encodeURIComponent(id)}`,
      );
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('remote 404')) {
        return null;
      }
      throw err;
    }
  }
  const { getExample } = await import('../core/entities/examples.js');
  return getExample(id);
}

export async function dispatchShow(
  ctx: DispatchContext,
  id: string,
): Promise<Record<string, unknown> | null> {
  const remote = resolveRemote(ctx);
  if (remote !== null) {
    try {
      return await remoteFetch<Record<string, unknown>>(
        remote,
        `/v1/show/${encodeURIComponent(id)}`,
      );
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('remote 404')) {
        return null;
      }
      throw err;
    }
  }
  const { getDatabase } = await import('../core/db/connection.js');
  const { detectEntityType } = await import('../types/ids.js');
  const t = detectEntityType(id);
  if (t === null) return null;
  const db = getDatabase();
  const table =
    t === 'doc' ? 'documents'
    : t === 'chunk' ? 'chunks'
    : t === 'ref' ? 'refs'
    : 'examples';
  const row = db
    .prepare(`SELECT * FROM ${table} WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;
  return row ?? null;
}

export async function dispatchListCollections(
  ctx: DispatchContext,
): Promise<CollectionSummary[]> {
  const remote = resolveRemote(ctx);
  if (remote !== null) {
    const json = await remoteFetch<{ collections: CollectionSummary[] }>(
      remote,
      '/v1/collections',
    );
    return json.collections;
  }
  const { listCollections } = await import('../core/admin/collections.js');
  return listCollections();
}
