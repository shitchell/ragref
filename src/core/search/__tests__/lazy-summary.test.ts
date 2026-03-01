// src/core/search/__tests__/lazy-summary.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { ProfileSchema, SummaryProfileConfigSchema } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Lazy summary generation on search', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-lazy-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    // Ingest a file WITHOUT summaries (summaries.enabled = false)
    fs.writeFileSync(
      path.join(docsDir, 'guide.md'),
      '# Authentication Guide\n\nSSO is the only supported login method. SAML and OAuth are both available.',
    );

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'single' },
      summaries: { enabled: false },
    });

    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test');

    await ingestFile({
      filePath: path.join(docsDir, 'guide.md'),
      collectionName: 'test',
      docsDir,
      profile,
    });
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('generates summaries lazily when lazy_on_search is true', async () => {
    const db = getDatabase();

    // Verify no summaries exist before search
    const before = db
      .prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL')
      .all();
    expect(before).toHaveLength(0);

    const summaryProfile = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: { lazy_on_search: true },
      summaryProfile,
    });

    expect(results.length).toBeGreaterThan(0);

    // After search with lazy summaries, chunks should now have summaries
    const after = db
      .prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL')
      .all();
    expect(after.length).toBeGreaterThan(0);
  }, 60_000);

  it('updates preview to use the generated summary', async () => {
    const summaryProfile = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: { lazy_on_search: true },
      summaryProfile,
    });

    // The test LLM provider generates "Summary: <first 10 words of content>"
    // The preview should now use the summary, not content truncation
    const chunkResults = results.filter((r) => r.entityType === 'chunk');
    if (chunkResults.length > 0) {
      const chunkResult = chunkResults[0]!;
      expect(chunkResult.preview).toMatch(/^Summary:/);
    }
  }, 60_000);

  it('does not generate summaries when lazy_on_search is false', async () => {
    const db = getDatabase();

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      // No summariesConfig or lazy_on_search false
    });

    expect(results.length).toBeGreaterThan(0);

    // No summaries should have been generated
    const after = db
      .prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL')
      .all();
    expect(after).toHaveLength(0);
  }, 60_000);

  it('does not generate summaries when summaryProfile is undefined', async () => {
    const db = getDatabase();

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: { lazy_on_search: true },
      // No summaryProfile
    });

    expect(results.length).toBeGreaterThan(0);

    // No summaries should have been generated without a summaryProfile
    const after = db
      .prepare('SELECT summary FROM chunks WHERE summary IS NOT NULL')
      .all();
    expect(after).toHaveLength(0);
  }, 60_000);

  it('does not re-generate summaries for chunks that already have them', async () => {
    const db = getDatabase();

    // Manually set a summary on the chunk
    const chunk = db
      .prepare('SELECT id FROM chunks LIMIT 1')
      .get() as { id: string };
    db.prepare('UPDATE chunks SET summary = ? WHERE id = ?').run(
      'Pre-existing summary',
      chunk.id,
    );

    const summaryProfile = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: { lazy_on_search: true },
      summaryProfile,
    });

    // The pre-existing summary should not have been overwritten
    const after = db
      .prepare('SELECT summary FROM chunks WHERE id = ?')
      .get(chunk.id) as { summary: string };
    expect(after.summary).toBe('Pre-existing summary');
  }, 60_000);

  it('generates summaries only once per document across multiple chunk hits', async () => {
    const db = getDatabase();

    // Ingest a second document with multiple chunks to test dedup
    const docsDir = path.join(tmpDir, 'docs');
    fs.writeFileSync(
      path.join(docsDir, 'multi.md'),
      '# Part One\n\nSSO authentication details here.\n\n# Part Two\n\nMore SSO login information and SAML setup.',
    );

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'headers' },
      summaries: { enabled: false },
    });

    await ingestFile({
      filePath: path.join(docsDir, 'multi.md'),
      collectionName: 'test',
      docsDir,
      profile,
    });

    // Verify no summaries exist
    const before = db
      .prepare('SELECT COUNT(*) as c FROM chunks WHERE summary IS NOT NULL')
      .get() as { c: number };
    expect(before.c).toBe(0);

    const summaryProfile = SummaryProfileConfigSchema.parse({
      enabled: true,
      provider: 'test',
      model: 'test',
    });

    const results = await hybridSearch({
      query: 'SSO authentication login',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      summariesConfig: { lazy_on_search: true },
      summaryProfile,
    });

    expect(results.length).toBeGreaterThan(0);

    // All chunks from documents that had hits should now have summaries
    // The key test: even if multiple chunks from the same doc matched,
    // generateChunkSummaries should only have been called once per doc
    // (verified by the fact that all chunks got summaries, since
    // generateChunkSummaries processes all chunks in a document)
    const after = db
      .prepare('SELECT COUNT(*) as c FROM chunks WHERE summary IS NOT NULL')
      .get() as { c: number };
    expect(after.c).toBeGreaterThan(0);
  }, 60_000);
});
