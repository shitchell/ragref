// src/core/search/__tests__/version-scoring.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('version scoring in hybrid search', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-version-scoring-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    // Two docs with similar content but different versions.
    // Both mention "work order" to ensure both are returned by a keyword/semantic search.
    fs.writeFileSync(
      path.join(docsDir, 'wo-964.md'),
      '# Work Order Management v9.6.4\n\nCreating and completing work orders in Asset Suite version 9.6.4. Navigate to M010 to add new work orders.',
    );
    fs.writeFileSync(
      path.join(docsDir, 'wo-800.md'),
      '# Work Order Management v8.0.0\n\nCreating and completing work orders in Asset Suite version 8.0.0. Navigate to M010 to add new work orders.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    const db = (await import('../../db/connection.js')).getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    // Ingest each file with a different version
    await ingestFile({
      filePath: path.join(docsDir, 'wo-964.md'),
      collectionName: 'test',
      docsDir,
      profile,
      version: '9.6.4',
    });
    await ingestFile({
      filePath: path.join(docsDir, 'wo-800.md'),
      collectionName: 'test',
      docsDir,
      profile,
      version: '8.0.0',
    });
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ranks matching version doc higher when queryVersion is provided', async () => {
    const results = await hybridSearch({
      query: 'work order management',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.4',
    });

    expect(results.length).toBeGreaterThanOrEqual(2);

    // Find results for each version
    const v964 = results.find((r) => r.title.includes('9.6.4'));
    const v800 = results.find((r) => r.title.includes('8.0.0'));

    expect(v964).toBeDefined();
    expect(v800).toBeDefined();

    // The 9.6.4 doc should have a higher score since it's an exact version match.
    // 8.0.0 is disjoint (different major), so its multiplier is 0.0 by default.
    expect(v964!.score).toBeGreaterThan(v800!.score);
  }, 60_000);

  it('returns results without version scoring when queryVersion is omitted', async () => {
    const results = await hybridSearch({
      query: 'work order management',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThanOrEqual(2);

    // Without queryVersion, both docs should have similar scores
    // (version multiplier defaults to 1.0 for both).
    const v964 = results.find((r) => r.title.includes('9.6.4'));
    const v800 = results.find((r) => r.title.includes('8.0.0'));

    expect(v964).toBeDefined();
    expect(v800).toBeDefined();
    expect(v964!.score).toBeGreaterThan(0);
    expect(v800!.score).toBeGreaterThan(0);
  }, 60_000);

  it('disjoint version doc scores near zero', async () => {
    const results = await hybridSearch({
      query: 'work order management',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.4',
    });

    const v800 = results.find((r) => r.title.includes('8.0.0'));
    // version_disjoint defaults to 0.0, so the disjoint doc should score 0
    expect(v800).toBeDefined();
    expect(v800!.score).toBe(0);
  }, 60_000);
});
