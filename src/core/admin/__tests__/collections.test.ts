// src/core/admin/__tests__/collections.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import { listCollections, getCollectionInfo } from '../collections.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('admin collection management', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-admin-col-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── listCollections ───────────────────────────────────────────────

  it('returns empty list when no collections exist', () => {
    const result = listCollections();
    expect(result).toEqual([]);
  });

  it('lists all collections with correct doc and chunk counts', async () => {
    // Collection 1: two docs
    const docsDir1 = path.join(tmpDir, 'docs1');
    fs.mkdirSync(docsDir1);
    fs.writeFileSync(path.join(docsDir1, 'a.md'), '# Alpha\n\nAlpha content.');
    fs.writeFileSync(path.join(docsDir1, 'b.md'), '# Beta\n\nBeta content.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir: docsDir1,
      collectionName: 'col-alpha',
      profile,
    });

    // Collection 2: one doc
    const docsDir2 = path.join(tmpDir, 'docs2');
    fs.mkdirSync(docsDir2);
    fs.writeFileSync(path.join(docsDir2, 'c.md'), '# Gamma\n\nGamma content.');

    await ingestDirectory({
      docsDir: docsDir2,
      collectionName: 'col-beta',
      profile,
    });

    const result = listCollections();
    expect(result).toHaveLength(2);

    // Ordered by name
    expect(result[0]!.name).toBe('col-alpha');
    expect(result[0]!.documentCount).toBe(2);
    expect(result[0]!.chunkCount).toBe(2);

    expect(result[1]!.name).toBe('col-beta');
    expect(result[1]!.documentCount).toBe(1);
    expect(result[1]!.chunkCount).toBe(1);

    // All should have createdAt set
    expect(result[0]!.createdAt).toBeTruthy();
    expect(result[1]!.createdAt).toBeTruthy();
  }, 60_000);

  // ── getCollectionInfo ─────────────────────────────────────────────

  it('returns null for nonexistent collection', () => {
    const result = getCollectionInfo('does-not-exist');
    expect(result).toBeNull();
  });

  it('gets detailed info with versions, tags, and content length', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'x.md'), '# X\n\nSome X content.');
    fs.writeFileSync(path.join(docsDir, 'y.txt'), 'Plain text Y content.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'detail-col',
      profile,
      tags: ['test-tag', 'another-tag'],
      version: '1.0.0',
    });

    const info = getCollectionInfo('detail-col');
    expect(info).not.toBeNull();

    // Basic counts
    expect(info!.name).toBe('detail-col');
    expect(info!.documentCount).toBe(2);
    expect(info!.chunkCount).toBe(2);

    // Content length should be positive
    expect(info!.totalContentLength).toBeGreaterThan(0);

    // Formats: md and txt
    expect(info!.formats.sort()).toEqual(['markdown', 'text']);

    // Versions
    expect(info!.versions).toEqual(['1.0.0']);

    // Tags
    expect(info!.tags.sort()).toEqual(['another-tag', 'test-tag']);

    // createdAt should be present
    expect(info!.createdAt).toBeTruthy();
  }, 60_000);

  it('returns multiple versions when documents have different versions', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'v1.md'), '# V1\n\nVersion 1 content.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    await ingestDirectory({
      docsDir,
      collectionName: 'multi-ver-col',
      profile,
      version: ['1.0.0', '2.0.0'],
    });

    const info = getCollectionInfo('multi-ver-col');
    expect(info).not.toBeNull();
    expect(info!.versions.sort()).toEqual(['1.0.0', '2.0.0']);
  }, 60_000);
});
