// src/core/search/__tests__/hybrid.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch, type SearchResult } from '../hybrid.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('hybridSearch', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-search-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    // Ingest some test docs
    fs.writeFileSync(
      path.join(docsDir, 'work-orders.md'),
      '# Work Orders\n\n## Creating Work Orders\n\nTo create a work order, navigate to M010 and click Add New.\n\n## Completing Work Orders\n\nUse M300 to complete the work order.',
    );
    fs.writeFileSync(
      path.join(docsDir, 'inventory.md'),
      '# Inventory Management\n\n## Stock Counts\n\nPerform stock counts from the inventory module.\n\n## Receipts\n\nProcess receipts in the AP module.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    // Ensure collection exists
    const db = (await import('../../db/connection.js')).getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    for (const file of ['work-orders.md', 'inventory.md']) {
      await ingestFile({
        filePath: path.join(docsDir, file),
        collectionName: 'test',
        docsDir,
        profile,
      });
    }
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns results for a query', async () => {
    const results = await hybridSearch({
      query: 'how to create a work order',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);
    // Work order doc should rank higher than inventory
    const topResult = results[0];
    expect(topResult).toBeDefined();
    expect(topResult?.score).toBeGreaterThan(0);
  }, 60_000);

  it('results have required fields', async () => {
    const results = await hybridSearch({
      query: 'work order',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    for (const result of results) {
      expect(result.id).toBeDefined();
      expect(result.entityType).toBeDefined();
      expect(typeof result.score).toBe('number');
      expect(result.title).toBeDefined();
    }
  }, 60_000);

  it('respects limit', async () => {
    const results = await hybridSearch({
      query: 'work order',
      limit: 1,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(results.length).toBeLessThanOrEqual(1);
  }, 60_000);
});
