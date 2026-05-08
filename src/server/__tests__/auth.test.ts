// src/server/__tests__/auth.test.ts
import { describe, it, expect } from 'vitest';
import {
  authenticate,
  extractBearer,
  requireScope,
  AuthError,
} from '../auth.js';

describe('extractBearer', () => {
  it('returns the token from a Bearer header', () => {
    expect(extractBearer('Bearer abc123')).toBe('abc123');
  });

  it('is case-insensitive on the scheme', () => {
    expect(extractBearer('bearer xyz')).toBe('xyz');
    expect(extractBearer('BEARER xyz')).toBe('xyz');
  });

  it('returns null when missing', () => {
    expect(extractBearer(undefined)).toBeNull();
  });

  it('returns null when scheme is wrong', () => {
    expect(extractBearer('Basic abc')).toBeNull();
  });

  it('returns null when token portion is empty', () => {
    expect(extractBearer('Bearer ')).toBeNull();
  });
});

describe('authenticate', () => {
  const TOKEN = 'super-secret-token-1234567890';

  it('accepts a matching bearer token and returns full scopes', () => {
    const caller = authenticate(`Bearer ${TOKEN}`, TOKEN);
    expect(caller).not.toBeNull();
    expect(caller?.scopes).toEqual(['read', 'ingest', 'admin']);
  });

  it('rejects missing Authorization header', () => {
    expect(authenticate(undefined, TOKEN)).toBeNull();
  });

  it('rejects wrong token', () => {
    expect(authenticate('Bearer wrong-token', TOKEN)).toBeNull();
  });

  it('rejects token with different length', () => {
    expect(authenticate('Bearer short', TOKEN)).toBeNull();
  });
});

describe('requireScope', () => {
  it('passes when scope present', () => {
    expect(() =>
      requireScope({ scopes: ['read'] }, 'read'),
    ).not.toThrow();
  });

  it('throws AuthError(403) when scope missing', () => {
    try {
      requireScope({ scopes: ['read'] }, 'admin');
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      const e = err as AuthError;
      expect(e.status).toBe(403);
      expect(e.code).toBe('forbidden');
      const problem = e.toProblem();
      expect(problem.status).toBe(403);
      expect(problem.title).toBe('Forbidden');
    }
  });
});
