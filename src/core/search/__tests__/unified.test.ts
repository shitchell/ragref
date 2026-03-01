// src/core/search/__tests__/unified.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch, type SearchResult } from '../hybrid.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { createRef } from '../../entities/refs.js';
import { createExample } from '../../entities/examples.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Unified search across entity types', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-unified-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    // Ingest a doc about authentication
    fs.writeFileSync(
      path.join(docsDir, 'auth.md'),
      '# Authentication\n\nUse SSO for login. Supports SAML and OAuth.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    // Ensure collection exists
    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    await ingestFile({
      filePath: path.join(docsDir, 'auth.md'),
      collectionName: 'test',
      docsDir,
      profile,
    });

    // Add a ref about SSO login
    await createRef({
      title: 'Login always uses SSO',
      content: 'The login page redirects to SSO provider. No local passwords.',
      confidence: 'high',
      source: 'tested',
      tags: ['auth', 'sso'],
    });

    // Add an example for SSO login code
    await createExample({
      title: 'SSO Login Code',
      content: 'await page.goto("/auth/sso"); await page.fill("#email", user);',
      language: 'typescript',
      context: 'Use for automated login in tests.',
      tags: ['auth', 'testing'],
    });
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns results from docs, refs, and examples', async () => {
    const results = await hybridSearch({
      query: 'SSO login authentication',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);

    const types = new Set(results.map((r) => r.entityType));
    // Should return at least 2 different entity types
    expect(types.size).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('filters by entity type — ref only', async () => {
    const refsOnly = await hybridSearch({
      query: 'SSO login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'ref',
    });

    expect(refsOnly.length).toBeGreaterThan(0);
    for (const r of refsOnly) {
      expect(r.entityType).toBe('ref');
    }
  }, 60_000);

  it('filters by entity type — example only', async () => {
    const examplesOnly = await hybridSearch({
      query: 'SSO login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'example',
    });

    expect(examplesOnly.length).toBeGreaterThan(0);
    for (const r of examplesOnly) {
      expect(r.entityType).toBe('example');
    }
  }, 60_000);

  it('filters by entity type — doc only (includes chunks since they are doc fragments)', async () => {
    const docsOnly = await hybridSearch({
      query: 'SSO login authentication',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'doc',
    });

    expect(docsOnly.length).toBeGreaterThan(0);
    for (const r of docsOnly) {
      // typeFilter 'doc' includes both doc and chunk results (chunks are sub-document fragments)
      expect(['doc', 'chunk']).toContain(r.entityType);
    }
    // Should NOT include refs or examples
    const types = new Set(docsOnly.map((r) => r.entityType));
    expect(types.has('ref')).toBe(false);
    expect(types.has('example')).toBe(false);
  }, 60_000);

  it('ref results have expected fields', async () => {
    const results = await hybridSearch({
      query: 'SSO login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'ref',
    });

    expect(results.length).toBeGreaterThan(0);
    const refResult = results[0]!;
    expect(refResult.id).toMatch(/^REF/);
    expect(refResult.entityType).toBe('ref');
    expect(refResult.title).toBe('Login always uses SSO');
    expect(refResult.score).toBeGreaterThan(0);
    expect(refResult.preview).toBeDefined();
    expect(refResult.contentLength).toBeGreaterThan(0);
    expect(refResult.tags).toContain('auth');
    expect(refResult.tags).toContain('sso');
    expect(refResult.confidence).toBe('high');
    expect(refResult.source).toBe('tested');
    // Ref results should NOT have collection or breadcrumb
    expect(refResult.collectionName).toBeUndefined();
    expect(refResult.breadcrumb).toBeUndefined();
  }, 60_000);

  it('example results have expected fields', async () => {
    const results = await hybridSearch({
      query: 'SSO login code',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'example',
    });

    expect(results.length).toBeGreaterThan(0);
    const exResult = results[0]!;
    expect(exResult.id).toMatch(/^EXP/);
    expect(exResult.entityType).toBe('example');
    expect(exResult.title).toBe('SSO Login Code');
    expect(exResult.score).toBeGreaterThan(0);
    expect(exResult.preview).toBeDefined();
    expect(exResult.contentLength).toBeGreaterThan(0);
    expect(exResult.tags).toContain('auth');
    expect(exResult.tags).toContain('testing');
    expect(exResult.language).toBe('typescript');
    expect(exResult.context).toBe('Use for automated login in tests.');
    // Example results should NOT have collection or breadcrumb
    expect(exResult.collectionName).toBeUndefined();
    expect(exResult.breadcrumb).toBeUndefined();
  }, 60_000);

  it('typeFilter "all" returns all entity types (same as no filter)', async () => {
    const allResults = await hybridSearch({
      query: 'SSO login authentication',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'all',
    });

    const noFilterResults = await hybridSearch({
      query: 'SSO login authentication',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    // Same result count and types
    expect(allResults.length).toBe(noFilterResults.length);
    const allTypes = new Set(allResults.map((r) => r.entityType));
    const noFilterTypes = new Set(noFilterResults.map((r) => r.entityType));
    expect(allTypes).toEqual(noFilterTypes);
  }, 60_000);

  it('tag filter works with refs and examples', async () => {
    const results = await hybridSearch({
      query: 'login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      tagFilter: ['sso'],
    });

    // Only the ref has the 'sso' tag (doc has no tags, example has 'auth' and 'testing')
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.tags).toContain('sso');
    }
  }, 60_000);

  it('collection filter does not exclude refs or examples', async () => {
    const results = await hybridSearch({
      query: 'SSO login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      collectionFilter: 'test',
    });

    // Should still return refs and examples even though they're not collection-scoped
    const types = new Set(results.map((r) => r.entityType));
    // At minimum, doc results from the collection should be there
    expect(results.length).toBeGreaterThan(0);
    // Refs and examples should NOT be excluded by collection filter
    expect(types.has('ref') || types.has('example')).toBe(true);
  }, 60_000);
});
