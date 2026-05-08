// src/server/__tests__/server.test.ts — HTTP server integration tests
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { createRef } from '../../core/entities/refs.js';
import { startServer, type ServerHandle } from '../index.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';

const TOKEN = 'test-token-1234567890abcdef';

describe('ragref HTTP server', () => {
  let tmpDir: string;
  let handle: ServerHandle;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-server-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    handle = await startServer({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      config: DEFAULT_CONFIG,
      version: '0.1.0-test',
    });
  });

  afterEach(async () => {
    await handle.close();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('GET /healthz (unauthenticated)', () => {
    it('returns ok status without auth header', async () => {
      const res = await fetch(`${handle.url}/healthz`);
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; db: string; model: string; version: string };
      expect(json.ok).toBe(true);
      expect(json.db).toBe('ok');
      expect(json.version).toBe('0.1.0-test');
    });
  });

  describe('auth', () => {
    it('returns 401 with problem+json when token missing', async () => {
      const res = await fetch(`${handle.url}/v1/collections`);
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      const json = (await res.json()) as { status: number; title: string };
      expect(json.status).toBe(401);
      expect(json.title).toBe('Unauthorized');
    });

    it('returns 401 when token is wrong', async () => {
      const res = await fetch(`${handle.url}/v1/collections`, {
        headers: { Authorization: 'Bearer wrong-token-xxx' },
      });
      expect(res.status).toBe(401);
    });

    it('returns 200 when token matches', async () => {
      const res = await fetch(`${handle.url}/v1/collections`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
    });
  });

  describe('GET /v1/refs/:id', () => {
    it('round-trips with the local entity layer', async () => {
      const created = await createRef({
        title: 'server-test-ref',
        content: 'hello from server test',
        tags: ['server', 'phaseA'],
      });

      const res = await fetch(`${handle.url}/v1/refs/${created.id}`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      const ref = (await res.json()) as { id: string; title: string; tags: string[] };
      expect(ref.id).toBe(created.id);
      expect(ref.title).toBe('server-test-ref');
      expect(ref.tags).toContain('server');
    });

    it('returns 404 when ref does not exist', async () => {
      const res = await fetch(`${handle.url}/v1/refs/REF_doesnotexist`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
    });
  });

  describe('GET /v1/collections', () => {
    it('returns a collections array (empty in fresh DB)', async () => {
      const res = await fetch(`${handle.url}/v1/collections`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { collections: unknown[] };
      expect(Array.isArray(json.collections)).toBe(true);
    });
  });

  describe('routing', () => {
    it('returns 404 for unknown routes', async () => {
      const res = await fetch(`${handle.url}/v1/nope`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(404);
    });

    it('returns 405 with Allow header on wrong method', async () => {
      const res = await fetch(`${handle.url}/v1/collections`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET');
    });
  });
});
