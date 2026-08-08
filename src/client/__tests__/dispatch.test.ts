// src/client/__tests__/dispatch.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { createRef } from '../../core/entities/refs.js';
import { startServer, type ServerHandle } from '../../server/index.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import {
  resolveRemote,
  dispatchSearch,
  dispatchGetRef,
  dispatchListCollections,
  dispatchShow,
} from '../dispatch.js';
import type { RagrefConfig } from '../../config/schema.js';

const TOKEN = 'dispatch-test-token-9876543210';

function withRemote(url: string): RagrefConfig {
  return {
    ...DEFAULT_CONFIG,
    remote: {
      enabled: true,
      url,
      token: TOKEN,
      timeout_ms: 5000,
    },
  };
}

describe('resolveRemote', () => {
  it('returns null when remote disabled and no overrides', () => {
    expect(resolveRemote({ config: DEFAULT_CONFIG })).toBeNull();
  });

  it('returns null when --local forces local', () => {
    const config = withRemote('http://x');
    expect(resolveRemote({ config, forceLocal: true })).toBeNull();
  });

  it('returns settings when remote enabled and url+token set', () => {
    const r = resolveRemote({ config: withRemote('http://example.invalid') });
    expect(r).not.toBeNull();
    expect(r?.url).toBe('http://example.invalid');
    expect(r?.token).toBe(TOKEN);
  });

  it('strips trailing slash from url', () => {
    const r = resolveRemote({ config: withRemote('http://example.invalid/') });
    expect(r?.url).toBe('http://example.invalid');
  });

  it('--remote overrides url even when config disabled', () => {
    const r = resolveRemote({
      config: DEFAULT_CONFIG,
      remoteOverride: 'http://override.invalid',
      tokenOverride: 'override-token',
    });
    expect(r?.url).toBe('http://override.invalid');
    expect(r?.token).toBe('override-token');
  });

  it('returns null when token is empty', () => {
    const config = { ...withRemote('http://x'), remote: { ...withRemote('http://x').remote, token: '' } };
    expect(resolveRemote({ config })).toBeNull();
  });
});

describe('dispatch round-trip via in-process server', () => {
  let tmpDir: string;
  let handle: ServerHandle;
  let config: RagrefConfig;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-dispatch-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    handle = await startServer({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      config: DEFAULT_CONFIG,
    });
    config = withRemote(handle.url);
  });

  afterEach(async () => {
    await handle.close();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('dispatchGetRef remote matches local result', async () => {
    const created = await createRef({
      title: 'dispatch-ref',
      content: 'dispatch test content',
      tags: ['dispatch'],
    });

    const remoteResult = await dispatchGetRef({ config }, created.id);
    const localResult = await dispatchGetRef(
      { config: DEFAULT_CONFIG, forceLocal: true },
      created.id,
    );

    expect(remoteResult).not.toBeNull();
    expect(localResult).not.toBeNull();
    expect(remoteResult?.id).toBe(created.id);
    expect(remoteResult?.title).toBe(localResult?.title);
    expect(remoteResult?.tags).toEqual(localResult?.tags);
  });

  it('dispatchGetRef returns null on 404', async () => {
    const r = await dispatchGetRef({ config }, 'REF_does_not_exist');
    expect(r).toBeNull();
  });

  it('dispatchListCollections returns array', async () => {
    const remote = await dispatchListCollections({ config });
    const local = await dispatchListCollections({
      config: DEFAULT_CONFIG,
      forceLocal: true,
    });
    expect(Array.isArray(remote)).toBe(true);
    expect(remote).toEqual(local);
  });

  it('dispatchSearch round-trips an empty query result', async () => {
    const remote = await dispatchSearch(
      { config },
      { query: 'something-not-indexed-xyzzy', limit: 5 },
    );
    expect(Array.isArray(remote)).toBe(true);
  });

  it('dispatchShow remote matches local for a ref', async () => {
    const created = await createRef({
      title: 'dispatch-show-ref',
      content: 'show test',
    });

    const remote = await dispatchShow({ config }, created.id);
    const local = await dispatchShow(
      { config: DEFAULT_CONFIG, forceLocal: true },
      created.id,
    );

    expect(remote).not.toBeNull();
    expect(local).not.toBeNull();
    expect(remote?.['id']).toBe(created.id);
    expect(remote?.['title']).toBe(local?.['title']);
  });
});
