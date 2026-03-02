// src/core/ingest/__tests__/re-summarize.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { reSummarize } from '../re-summarize.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { generateDocId, generateChunkId } from '../../../types/ids.js';
import { SummaryProfileConfigSchema } from '../../../config/schema.js';
import { computePromptHash } from '../summaries.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('re-summarize', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-resumm-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = dbPath + suffix;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  });

  function insertDocWithChunks(
    collection: string,
    promptHash: string,
    opts?: { chunkCount?: number },
  ): string {
    const db = getDatabase();
    const docId = generateDocId();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run(collection);
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, collection, 'Doc', 'doc.md', 'content', `hash-${docId}`, 'markdown');

    const count = opts?.chunkCount ?? 1;
    for (let i = 0; i < count; i++) {
      db.prepare(
        `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        generateChunkId(docId, i),
        docId,
        i,
        `Chunk ${i} content for testing.`,
        'headers',
        'Old summary',
        'test',
        promptHash,
      );
    }
    return docId;
  }

  it('re-summarizes all chunks when no filters set', async () => {
    const db = getDatabase();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('test-col', 'oldhash');

    const result = await reSummarize({ summaryConfig });
    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);

    const chunk = db.prepare('SELECT summary, summary_prompt_hash FROM chunks').get() as Record<string, unknown>;
    expect(chunk['summary']).not.toBe('Old summary');
    expect(chunk['summary_prompt_hash']).not.toBe('oldhash');
  });

  it('re-summarizes multiple chunks across documents', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('col-a', 'oldhash', { chunkCount: 2 });
    insertDocWithChunks('col-b', 'oldhash', { chunkCount: 3 });

    const result = await reSummarize({ summaryConfig });
    expect(result.summarized).toBe(5);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);
  });

  it('filters by collection', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('col-a', 'hash1');
    insertDocWithChunks('col-b', 'hash1');

    const result = await reSummarize({ summaryConfig, collectionName: 'col-a' });
    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);
  });

  it('re-summarizes only prompt-changed chunks when flag is set', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    const currentHash = computePromptHash(summaryConfig.prompt_template);

    // Insert with current hash -- should skip
    insertDocWithChunks('test-col', currentHash);

    const result = await reSummarize({ summaryConfig, promptChangedOnly: true });
    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it('re-summarizes chunks with stale prompt hash when promptChangedOnly is set', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    // Insert with old hash -- should be re-summarized
    insertDocWithChunks('test-col', 'stale-hash');

    const result = await reSummarize({ summaryConfig, promptChangedOnly: true });
    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(0);
  });

  it('re-summarizes chunks with null prompt hash when promptChangedOnly is set', async () => {
    const db = getDatabase();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    // Insert a chunk with null summary_prompt_hash
    const docId = generateDocId();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test-col');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test-col', 'Doc', 'doc.md', 'content', 'hash-null', 'markdown');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(generateChunkId(docId, 0), docId, 0, 'Chunk content.', 'headers', null, null, null);

    const result = await reSummarize({ summaryConfig, promptChangedOnly: true });
    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(0);
  });

  it('combines collection and promptChangedOnly filters', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    const currentHash = computePromptHash(summaryConfig.prompt_template);

    // col-a: current hash (should skip)
    insertDocWithChunks('col-a', currentHash);
    // col-a: old hash (should re-summarize)
    insertDocWithChunks('col-a', 'old-hash');
    // col-b: old hash (should be excluded by collection filter)
    insertDocWithChunks('col-b', 'old-hash');

    const result = await reSummarize({
      summaryConfig,
      collectionName: 'col-a',
      promptChangedOnly: true,
    });
    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);
  });

  it('returns zeros when no chunks exist', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    const result = await reSummarize({ summaryConfig });
    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);
  });

  it('updates summary_model and summary_prompt_hash on re-summarized chunks', async () => {
    const db = getDatabase();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    const expectedHash = computePromptHash(summaryConfig.prompt_template);
    insertDocWithChunks('test-col', 'oldhash');

    await reSummarize({ summaryConfig });

    const chunk = db.prepare('SELECT summary_model, summary_prompt_hash FROM chunks').get() as Record<string, unknown>;
    expect(chunk['summary_model']).toBe('test');
    expect(chunk['summary_prompt_hash']).toBe(expectedHash);
  });

  it('uses batch generation when provider supports it', async () => {
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });
    insertDocWithChunks('test-col', 'oldhash', { chunkCount: 3 });

    // The test provider has generateBatch -- just verify it succeeds
    const result = await reSummarize({ summaryConfig });
    expect(result.summarized).toBe(3);
    expect(result.failed).toBe(0);
  });
});
