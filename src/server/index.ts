// src/server/index.ts
//
// Why raw `node:http` instead of a framework (hono / express / fastify):
//   - the existing MCP HTTP transport (src/mcp/http.ts) already uses raw http
//     and we want to converge on one tiny pattern, not three;
//   - the v0.2 REST surface is small (six endpoints in Phase A, ~ten total)
//     and routing can stay a switch/regex without becoming unreadable;
//   - zero new runtime deps keeps the install footprint flat for laptops and
//     the planned systemd unit.
//
// If the route table gets larger or middleware composition gets messy we'll
// revisit (hono is the favourite for that day — Streamable-HTTP-ready and
// fits a Node 20 runtime cleanly).
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Server } from 'node:http';
import type { RagrefConfig } from '../config/schema.js';
import {
  AuthError,
  authenticate,
  requireScope,
  type Caller,
  type ProblemDetails,
} from './auth.js';
import { hybridSearch, type EntityTypeFilter } from '../core/search/hybrid.js';
import { getRef } from '../core/entities/refs.js';
import { getExample } from '../core/entities/examples.js';
import { listCollections } from '../core/admin/collections.js';
import { getDatabase } from '../core/db/connection.js';
import { detectEntityType } from '../types/ids.js';

export interface ServerOptions {
  host: string;
  port: number;
  /** Resolved bearer token. Required — server refuses to start without one. */
  token: string;
  /** Loaded ragref config (used for search defaults). */
  config: RagrefConfig;
  /** Reported in /healthz. Falls back to '0.1.0'. */
  version?: string;
}

export interface ServerHandle {
  httpServer: Server;
  url: string;
  close: () => Promise<void>;
}

const PROBLEM_CT = 'application/problem+json';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

function sendProblem(res: ServerResponse, problem: ProblemDetails): void {
  const buf = Buffer.from(JSON.stringify(problem));
  res.writeHead(problem.status, {
    'Content-Type': PROBLEM_CT,
    'Content-Length': buf.length,
  });
  res.end(buf);
}

function notFound(res: ServerResponse, detail?: string): void {
  sendProblem(res, {
    type: 'urn:ragref:error:not-found',
    title: 'Not Found',
    status: 404,
    detail,
  });
}

function badRequest(res: ServerResponse, detail: string): void {
  sendProblem(res, {
    type: 'urn:ragref:error:bad-request',
    title: 'Bad Request',
    status: 400,
    detail,
  });
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendProblem(res, {
    type: 'urn:ragref:error:method-not-allowed',
    title: 'Method Not Allowed',
    status: 405,
  });
}

async function readJsonBody<T>(req: IncomingMessage, limitBytes = 1_048_576): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > limitBytes) {
      throw new Error('request body too large');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {} as T;
  const text = Buffer.concat(chunks).toString('utf-8');
  if (text.trim().length === 0) return {} as T;
  return JSON.parse(text) as T;
}

interface SearchRequestBody {
  query?: unknown;
  k?: unknown;
  collection?: unknown;
  mode?: unknown;
  type?: unknown;
  tags?: unknown;
  version?: unknown;
}

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

const ENTITY_TYPE_FILTERS = ['doc', 'chunk', 'ref', 'example', 'all'] as const;

function isEntityTypeFilter(v: unknown): v is EntityTypeFilter {
  return typeof v === 'string' && (ENTITY_TYPE_FILTERS as readonly string[]).includes(v);
}

function authenticateOr401(
  req: IncomingMessage,
  token: string,
): Caller {
  const caller = authenticate(req.headers['authorization'], token);
  if (caller === null) {
    throw new AuthError(401, 'unauthorized', 'missing or invalid bearer token');
  }
  return caller;
}

export function createServer(options: ServerOptions): Server {
  const { token, config } = options;
  const version = options.version ?? '0.1.0';

  return createHttpServer((req, res) => {
    void handleRequest(req, res, token, config, version).catch((err: unknown) => {
      if (!res.headersSent) {
        if (err instanceof AuthError) {
          sendProblem(res, err.toProblem());
          return;
        }
        sendProblem(res, {
          type: 'urn:ragref:error:internal',
          title: 'Internal Server Error',
          status: 500,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  config: RagrefConfig,
  version: string,
): Promise<void> {
  const url = req.url ?? '/';
  const method = req.method ?? 'GET';
  // Strip any query string for path matching; we don't use it today.
  const pathname = url.split('?', 1)[0] ?? '/';

  // ── Health (unauthenticated) ─────────────────────────────────────
  if (pathname === '/healthz' && method === 'GET') {
    return sendHealthz(res, version);
  }

  // ── /v1/* — all require auth ─────────────────────────────────────
  if (!pathname.startsWith('/v1/')) {
    return notFound(res);
  }

  const caller = authenticateOr401(req, token);

  if (pathname === '/v1/search' && method === 'POST') {
    requireScope(caller, 'read');
    return handleSearch(req, res, config);
  }

  if (pathname === '/v1/collections' && method === 'GET') {
    requireScope(caller, 'read');
    return handleCollections(res);
  }

  let m: RegExpMatchArray | null;

  m = /^\/v1\/refs\/([^/]+)$/.exec(pathname);
  if (m !== null && method === 'GET') {
    requireScope(caller, 'read');
    return handleGetRef(res, m[1] as string);
  }

  m = /^\/v1\/examples\/([^/]+)$/.exec(pathname);
  if (m !== null && method === 'GET') {
    requireScope(caller, 'read');
    return handleGetExample(res, m[1] as string);
  }

  m = /^\/v1\/show\/([^/]+)$/.exec(pathname);
  if (m !== null && method === 'GET') {
    requireScope(caller, 'read');
    return handleShow(res, m[1] as string);
  }

  // Method-not-allowed differentiation: if the path matches a known route
  // but the method is wrong, return 405 with Allow header.
  if (pathname === '/v1/search') return methodNotAllowed(res, 'POST');
  if (pathname === '/v1/collections') return methodNotAllowed(res, 'GET');
  if (/^\/v1\/(refs|examples|show)\/[^/]+$/.test(pathname)) {
    return methodNotAllowed(res, 'GET');
  }

  return notFound(res, `unknown route: ${method} ${pathname}`);
}

function sendHealthz(res: ServerResponse, version: string): void {
  let dbStatus: 'ok' | 'error' = 'ok';
  try {
    const db = getDatabase();
    db.prepare('SELECT 1').get();
  } catch {
    dbStatus = 'error';
  }

  // Phase A doesn't load an embedding model in `serve` startup yet (Phase B
  // adds the pre-warm). Report 'not-loaded' truthfully until then.
  sendJson(res, 200, {
    ok: true,
    db: dbStatus,
    model: 'not-loaded',
    version,
  });
}

async function handleSearch(
  req: IncomingMessage,
  res: ServerResponse,
  config: RagrefConfig,
): Promise<void> {
  let body: SearchRequestBody;
  try {
    body = await readJsonBody<SearchRequestBody>(req);
  } catch (err) {
    return badRequest(res, err instanceof Error ? err.message : 'invalid JSON body');
  }

  if (!isString(body.query) || body.query.trim().length === 0) {
    return badRequest(res, 'query is required (string)');
  }

  const limit =
    typeof body.k === 'number' && Number.isFinite(body.k) && body.k > 0
      ? Math.floor(body.k)
      : config.search.default_limit;

  const collectionFilter = isString(body.collection) ? body.collection : undefined;
  let typeFilter: EntityTypeFilter = 'all';
  if (body.type !== undefined) {
    if (!isEntityTypeFilter(body.type)) {
      return badRequest(
        res,
        `type must be one of: ${ENTITY_TYPE_FILTERS.join(', ')}`,
      );
    }
    typeFilter = body.type;
  }
  const tagFilter = isStringArray(body.tags) ? body.tags : undefined;
  const queryVersion = isString(body.version) ? body.version : undefined;

  const results = await hybridSearch({
    query: body.query,
    limit,
    searchConfig: config.search,
    displayConfig: config.display,
    collectionFilter,
    typeFilter,
    tagFilter,
    queryVersion,
    summariesConfig: config.summaries,
  });

  sendJson(res, 200, { results });
}

function handleCollections(res: ServerResponse): void {
  sendJson(res, 200, { collections: listCollections() });
}

function handleGetRef(res: ServerResponse, id: string): void {
  const ref = getRef(id);
  if (ref === null) return notFound(res, `ref not found: ${id}`);
  sendJson(res, 200, ref);
}

function handleGetExample(res: ServerResponse, id: string): void {
  const example = getExample(id);
  if (example === null) return notFound(res, `example not found: ${id}`);
  sendJson(res, 200, example);
}

function handleShow(res: ServerResponse, id: string): void {
  const entityType = detectEntityType(id);
  if (entityType === null) {
    return badRequest(res, `unknown entity type for id: ${id}`);
  }

  const db = getDatabase();
  let row: Record<string, unknown> | undefined;

  switch (entityType) {
    case 'doc':
      row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      break;
    case 'chunk':
      row = db.prepare('SELECT * FROM chunks WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      break;
    case 'ref':
      row = db.prepare('SELECT * FROM refs WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      break;
    case 'example':
      row = db.prepare('SELECT * FROM examples WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      break;
    default:
      return badRequest(res, `unsupported entity type: ${String(entityType)}`);
  }

  if (row === undefined) return notFound(res, `entity not found: ${id}`);
  sendJson(res, 200, row);
}

/**
 * Convenience: start the server bound to host:port and return a handle.
 * `port: 0` lets the OS assign a free port (used by tests).
 */
export async function startServer(options: ServerOptions): Promise<ServerHandle> {
  const httpServer = createServer(options);

  await new Promise<void>((resolve) => {
    httpServer.listen(options.port, options.host, () => resolve());
  });

  const addr = httpServer.address();
  if (addr === null || typeof addr === 'string') {
    throw new Error('unexpected server address');
  }
  const url = `http://${options.host}:${String(addr.port)}`;

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return { httpServer, url, close };
}
