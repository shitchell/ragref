// src/core/admin/__tests__/re-embed.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { createRef } from '../../entities/refs.js';
import { createExample } from '../../entities/examples.js';
import { reEmbed, type ReEmbedResult } from '../re-embed.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('admin re-embed', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-re-embed-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('re-embeds all documents and chunks', async () => {
    // Set up test data: ingest a small directory
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'alpha.md'), '# Alpha\n\nAlpha content here.');
    fs.writeFileSync(path.join(docsDir, 'beta.md'), '# Beta\n\nBeta content here.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'test-col',
      profile,
    });

    const result = await reEmbed({ embeddingProvider: 'local' });

    expect(result.documents).toBeGreaterThan(0);
    expect(result.chunks).toBeGreaterThan(0);
    expect(result.refs).toBe(0);
    expect(result.examples).toBe(0);
    expect(result.failed).toBe(0);
  }, 120_000);

  it('reports 0 refs and examples when none exist', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'test.md'), '# Test\n\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'test-col',
      profile,
    });

    const result = await reEmbed({ embeddingProvider: 'local' });

    expect(result.refs).toBe(0);
    expect(result.examples).toBe(0);
  }, 120_000);

  it('re-embeds refs and examples when they exist', async () => {
    await createRef({
      title: 'Test Ref',
      content: 'Reference content for re-embedding.',
    });
    await createExample({
      title: 'Test Example',
      content: 'console.log("re-embed test");',
    });

    const result = await reEmbed({ embeddingProvider: 'local' });

    expect(result.refs).toBe(1);
    expect(result.examples).toBe(1);
    expect(result.failed).toBe(0);
  }, 120_000);

  it('filters by collection for docs and chunks only', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# A\n\nContent A.');
    fs.writeFileSync(path.join(docsDir, 'b.md'), '# B\n\nContent B.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'col-one',
      profile,
    });

    const docsDir2 = path.join(tmpDir, 'docs2');
    fs.mkdirSync(docsDir2);
    fs.writeFileSync(path.join(docsDir2, 'c.md'), '# C\n\nContent C.');

    await ingestDirectory({
      docsDir: docsDir2,
      collectionName: 'col-two',
      profile,
    });

    // Also create a ref (not collection-scoped)
    await createRef({
      title: 'Standalone Ref',
      content: 'Not collection-scoped.',
    });

    // Filter to col-one only: should skip col-two docs AND skip refs/examples
    const result = await reEmbed({
      embeddingProvider: 'local',
      collectionName: 'col-one',
    });

    expect(result.documents).toBe(2);
    expect(result.chunks).toBe(2);
    // Refs and examples are skipped when collection filter is active
    expect(result.refs).toBe(0);
    expect(result.examples).toBe(0);
    expect(result.failed).toBe(0);
  }, 120_000);

  it('returns 0 counts for nonexistent collection', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'x.md'), '# X\n\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'real-col',
      profile,
    });

    const result = await reEmbed({
      embeddingProvider: 'local',
      collectionName: 'nonexistent',
    });

    expect(result.documents).toBe(0);
    expect(result.chunks).toBe(0);
    expect(result.refs).toBe(0);
    expect(result.examples).toBe(0);
    expect(result.failed).toBe(0);
  }, 120_000);

  it('updates embedding_model in meta table', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'meta.md'), '# Meta\n\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    await ingestDirectory({
      docsDir,
      collectionName: 'test-col',
      profile,
    });

    await reEmbed({ embeddingProvider: 'local' });

    const db = getDatabase();
    const row = db
      .prepare("SELECT value FROM meta WHERE key = 'embedding_model'")
      .get() as { value: string } | undefined;

    expect(row).toBeDefined();
    expect(row!.value).toBeTruthy();
  }, 120_000);
});
