// src/server/auth.ts — bearer token auth + scope checks (design D3)
import * as fs from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';

export type Scope = 'read' | 'ingest' | 'admin';

export interface Caller {
  scopes: Scope[];
}

export interface AuthOptions {
  /** Env var name to read the token from (e.g. RAGREF_AUTH_TOKEN). */
  tokenEnv?: string;
  /** Optional file path containing the token (overrides env when set). */
  tokenFile?: string;
}

/**
 * RFC 7807 problem+json error body.
 */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
}

/**
 * Resolve the configured server token from env or file.
 * File takes precedence over env when both are set.
 * Returns null if no token is configured (server should refuse to start).
 */
export function resolveServerToken(opts: AuthOptions): string | null {
  if (opts.tokenFile !== undefined && opts.tokenFile.length > 0) {
    try {
      const raw = fs.readFileSync(opts.tokenFile, 'utf-8').trim();
      if (raw.length > 0) return raw;
    } catch {
      return null;
    }
  }
  if (opts.tokenEnv !== undefined && opts.tokenEnv.length > 0) {
    const v = process.env[opts.tokenEnv];
    if (v !== undefined && v.length > 0) return v;
  }
  return null;
}

/**
 * Extract the bearer token from an Authorization header value.
 * Returns null when missing or malformed.
 */
export function extractBearer(authHeader: string | undefined): string | null {
  if (authHeader === undefined) return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * Authenticate an incoming request. Returns a Caller with full scopes when
 * the bearer token matches the configured server token (single-shared-token
 * model — see D3). Returns null on missing/invalid token.
 *
 * Compares SHA-256 digests with timingSafeEqual so the comparison runs in
 * constant time regardless of presented-token length — bailing on length
 * mismatch (or comparing raw strings of different lengths) leaks the
 * configured token length via response timing.
 */
export function authenticate(
  authHeader: string | undefined,
  configuredToken: string,
): Caller | null {
  const presented = extractBearer(authHeader);
  if (presented === null) return null;
  if (!constantTimeEqual(presented, configuredToken)) return null;
  return { scopes: ['read', 'ingest', 'admin'] };
}

function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Assert a caller has the given scope. Throws an AuthError on failure.
 */
export function requireScope(caller: Caller, scope: Scope): void {
  if (!caller.scopes.includes(scope)) {
    throw new AuthError(403, 'forbidden', `missing required scope: ${scope}`);
  }
}

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403,
    public readonly code: 'unauthorized' | 'forbidden',
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }

  toProblem(): ProblemDetails {
    return {
      type: `urn:ragref:error:${this.code}`,
      title: this.code === 'unauthorized' ? 'Unauthorized' : 'Forbidden',
      status: this.status,
      detail: this.message,
    };
  }
}
