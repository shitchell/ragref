// src/core/ingest/__tests__/pipeline.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ingestDirectory, ingestFile } from '../pipeline.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { ProfileSchema } from '../../../config/schema.js';

describe('ingestFile', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-ingest-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests a markdown file and creates document + chunks', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'guide.md'),
      '# Guide\n\n## Section 1\n\nContent one.\n\n## Section 2\n\nContent two.\n\n## Section 3\n\nContent three.',
    );

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'headers' },
    });

    const result = await ingestFile({
      filePath: path.join(docsDir, 'guide.md'),
      collectionName: 'test-docs',
      docsDir,
      profile,
      tags: ['test'],
    });

    expect(result.documentId).toMatch(/^DOC/);
    expect(result.chunkCount).toBeGreaterThan(0);
  }, 60_000); // Embedding model may need loading
});

describe('ingestDirectory', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-ingest-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests all matching files in a directory', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# Doc A\n\nContent A.');
    fs.writeFileSync(path.join(docsDir, 'b.txt'), 'Plain text B.');
    fs.writeFileSync(path.join(docsDir, 'c.json'), '{}'); // Should be skipped by default glob

    const profile = ProfileSchema.parse({});
    const results = await ingestDirectory({
      docsDir,
      collectionName: 'test-docs',
      profile,
      glob: '**/*.{md,txt}',
    });

    expect(results.documentsIngested).toBe(2);
    expect(results.totalChunks).toBeGreaterThan(0);
  }, 60_000);

  it('skips unchanged files on re-ingest', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# Doc A\n\nContent.');

    const profile = ProfileSchema.parse({});
    const opts = { docsDir, collectionName: 'test-docs', profile, glob: '**/*.md' };

    const first = await ingestDirectory(opts);
    expect(first.documentsIngested).toBe(1);

    const second = await ingestDirectory(opts);
    expect(second.documentsIngested).toBe(0);
    expect(second.documentsSkipped).toBe(1);
  }, 60_000);
});
