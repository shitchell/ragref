// src/core/search/__tests__/entity-weights.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { createRef } from '../../entities/refs.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Entity type weight multipliers', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-entity-weights-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    // Ingest a doc about work order scheduling
    fs.writeFileSync(
      path.join(docsDir, 'scheduling.md'),
      '# Work Order Scheduling\n\nScheduling work orders requires selecting a date, crew, and priority level.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    await ingestFile({
      filePath: path.join(docsDir, 'scheduling.md'),
      collectionName: 'test',
      docsDir,
      profile,
    });

    // Add a ref with very similar content to the doc
    await createRef({
      title: 'Work Order Scheduling Process',
      content: 'Scheduling work orders requires selecting a date, crew, and priority level for the job.',
      confidence: 'high',
      source: 'tested',
      tags: ['scheduling'],
    });
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('refs score higher than docs with default entity weights (ref gets 1.15x)', async () => {
    // Default config has entity_weight_ref = 1.15, entity_weight_doc = 1.0
    const results = await hybridSearch({
      query: 'work order scheduling',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);

    // Find the ref and doc results
    const refResult = results.find((r) => r.entityType === 'ref');
    const docResult = results.find((r) => r.entityType === 'doc' || r.entityType === 'chunk');

    expect(refResult).toBeDefined();
    expect(docResult).toBeDefined();

    // With the 1.15x weight, the ref should score higher than the doc
    // (assuming similar semantic distance since content is nearly identical)
    expect(refResult!.score).toBeGreaterThan(docResult!.score);
  }, 60_000);

  it('equal weights produce no boost but still returns results', async () => {
    // Override all entity weights to 1.0 (no boost for any type)
    const equalWeightConfig = {
      ...DEFAULT_CONFIG.search,
      entity_weight_doc: 1.0,
      entity_weight_chunk: 1.0,
      entity_weight_ref: 1.0,
      entity_weight_example: 1.0,
    };

    const results = await hybridSearch({
      query: 'work order scheduling',
      limit: 10,
      searchConfig: equalWeightConfig,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);

    // With equal weights, both refs and docs should appear
    const refResult = results.find((r) => r.entityType === 'ref');
    const docResult = results.find((r) => r.entityType === 'doc' || r.entityType === 'chunk');

    expect(refResult).toBeDefined();
    expect(docResult).toBeDefined();
  }, 60_000);
});
