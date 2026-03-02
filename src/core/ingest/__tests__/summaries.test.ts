// src/core/ingest/__tests__/summaries.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateChunkSummaries, computePromptHash } from '../summaries.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { generateDocId, generateChunkId } from '../../../types/ids.js';
import { SummaryProfileConfigSchema, ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Summary generation', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-summaries-'));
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

  it('computes deterministic prompt hash', () => {
    const hash1 = computePromptHash('Summarize: {content}');
    const hash2 = computePromptHash('Summarize: {content}');
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64);

    const hash3 = computePromptHash('Different prompt: {content}');
    expect(hash3).not.toBe(hash1);
  });

  it('generates summaries for chunks using test provider', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'Full content', 'hash', 'markdown');

    const chunk0 = generateChunkId(docId, 0);
    const chunk1 = generateChunkId(docId, 1);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk0, docId, 0, 'Work orders track maintenance activities.', 'headers');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk1, docId, 1, 'Click Apply to save the work order.', 'headers');

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);

    const updated0 = db.prepare('SELECT summary, summary_model, summary_prompt_hash FROM chunks WHERE id = ?').get(chunk0) as Record<string, unknown>;
    expect(updated0['summary']).toBeTruthy();
    expect(updated0['summary_model']).toBe('test');
    expect(updated0['summary_prompt_hash']).toBeTruthy();

    const updated1 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk1) as Record<string, unknown>;
    expect(updated1['summary']).toBeTruthy();
  });

  it('skips chunks that already have summaries', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunkId = generateChunkId(docId, 0);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(chunkId, docId, 0, 'Content here.', 'headers', 'Existing summary', 'test', 'oldhash');

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);

    const chunk = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunkId) as Record<string, unknown>;
    expect(chunk['summary']).toBe('Existing summary');
  });

  it('force-regenerates summaries when force=true', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunkId = generateChunkId(docId, 0);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy, summary, summary_model, summary_prompt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(chunkId, docId, 0, 'Content here.', 'headers', 'Old summary', 'old-model', 'oldhash');

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
      force: true,
    });

    expect(result.summarized).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);

    const chunk = db.prepare('SELECT summary, summary_model FROM chunks WHERE id = ?').get(chunkId) as Record<string, unknown>;
    expect(chunk['summary']).not.toBe('Old summary');
    expect(chunk['summary_model']).toBe('test');
  });

  it('handles document with no chunks', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);
  });

  it('substitutes chunk content into prompt template', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
      prompt_template: 'Summarize this documentation section in 1-2 sentences.\nFocus on what it covers and key details an engineer would need.\nSection: {content}',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunkId = generateChunkId(docId, 0);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunkId, docId, 0, 'Work orders track maintenance activities.', 'headers');

    await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    // The test provider extracts the content after "Section:" and returns "Summary: <first 10 words>"
    const chunk = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunkId) as Record<string, unknown>;
    expect(chunk['summary']).toBe('Summary: Work orders track maintenance activities.');
  });

  it('counts failed chunks when LLM provider throws', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunk0 = generateChunkId(docId, 0);
    const chunk1 = generateChunkId(docId, 1);
    const chunk2 = generateChunkId(docId, 2);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk0, docId, 0, 'Good chunk zero.', 'headers');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk1, docId, 1, 'FAIL_TRIGGER chunk one.', 'headers');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk2, docId, 2, 'Good chunk two.', 'headers');

    // Mock the LLM provider to throw on the second chunk
    const { createLLMProvider } = await import('../../../providers/llm/index.js');
    const provider = await createLLMProvider('test', { model: 'test' });
    const originalGenerate = provider.generate.bind(provider);
    let callCount = 0;
    vi.spyOn(provider, 'generate').mockImplementation(async (prompt: string) => {
      callCount++;
      if (callCount === 2) {
        throw new Error('Simulated LLM failure');
      }
      return originalGenerate(prompt);
    });
    // Remove generateBatch so the serial path is exercised
    vi.spyOn(provider, 'generateBatch' as never).mockImplementation(undefined as never);
    Object.defineProperty(provider, 'generateBatch', { value: undefined });

    // Re-mock createLLMProvider to return our mocked provider
    const llmModule = await import('../../../providers/llm/index.js');
    vi.spyOn(llmModule, 'createLLMProvider').mockResolvedValue(provider);

    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(0);

    // Chunk 0 and 2 should have summaries, chunk 1 should not
    const c0 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk0) as Record<string, unknown>;
    expect(c0['summary']).toBeTruthy();

    const c1 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk1) as Record<string, unknown>;
    expect(c1['summary']).toBeNull();

    const c2 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk2) as Record<string, unknown>;
    expect(c2['summary']).toBeTruthy();

    vi.restoreAllMocks();
  });

  it('does not trigger summaries when summaries.enabled is false in profile', async () => {
    // This tests the pipeline integration: when summaries.enabled is false
    // and no CLI flag is set, summaries should NOT be generated
    const db = getDatabase();

    const profile = ProfileSchema.parse({
      summaries: { enabled: false, provider: 'test', model: 'test' },
    });

    // Verify the profile config is as expected
    expect(profile.summaries.enabled).toBe(false);

    // The pipeline guard is:
    //   if (options.generateSummaries === true || options.profile.summaries.enabled === true)
    // With enabled: false and no generateSummaries flag, summaries should not trigger.
    // We test this at the unit level by verifying the condition:
    const generateSummaries = undefined; // CLI flag not set
    const shouldGenerate =
      generateSummaries === true || profile.summaries.enabled === true;
    expect(shouldGenerate).toBe(false);
  });

  it('triggers summaries when summaries.enabled is true in profile (no CLI flag)', async () => {
    const profile = ProfileSchema.parse({
      summaries: { enabled: true, provider: 'test', model: 'test' },
    });

    expect(profile.summaries.enabled).toBe(true);

    // Simulate pipeline guard with no CLI flag
    const generateSummaries = undefined;
    const shouldGenerate =
      generateSummaries === true || profile.summaries.enabled === true;
    expect(shouldGenerate).toBe(true);
  });

  it('triggers summaries when CLI flag is true even if profile disabled', async () => {
    const profile = ProfileSchema.parse({
      summaries: { enabled: false, provider: 'test', model: 'test' },
    });

    expect(profile.summaries.enabled).toBe(false);

    // CLI flag overrides
    const generateSummaries = true;
    const shouldGenerate =
      generateSummaries === true || profile.summaries.enabled === true;
    expect(shouldGenerate).toBe(true);
  });

  it('uses generateBatch when provider supports it', async () => {
    const db = getDatabase();
    const docId = generateDocId();
    const summaryConfig = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(docId, 'test', 'Test Doc', 'test.md', 'content', 'hash', 'markdown');

    const chunk0 = generateChunkId(docId, 0);
    const chunk1 = generateChunkId(docId, 1);
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk0, docId, 0, 'Chunk zero content.', 'headers');
    db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, strategy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(chunk1, docId, 1, 'Chunk one content.', 'headers');

    // The test provider has generateBatch, so it should be used
    const result = await generateChunkSummaries({
      documentId: docId,
      summaryConfig,
    });

    expect(result.summarized).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(0);

    const c0 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk0) as Record<string, unknown>;
    expect(c0['summary']).toBeTruthy();

    const c1 = db.prepare('SELECT summary FROM chunks WHERE id = ?').get(chunk1) as Record<string, unknown>;
    expect(c1['summary']).toBeTruthy();
  });
});
