// src/__tests__/e2e-phase3.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 3 E2E: converters + summaries', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p3-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests HTML files and searches across them', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'guide.html'),
      `<html><head><title>Setup Guide</title></head>
       <body>
         <h1>Installation</h1>
         <p>Install the application using the <a href="./config.html">configuration guide</a>.</p>
         <h2>Prerequisites</h2>
         <p>You need Node.js 18+ and npm installed.</p>
       </body></html>`,
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    const result = await ingestDirectory({
      docsDir,
      collectionName: 'test-html',
      profile,
    });
    expect(result.documentsIngested).toBe(1);
    expect(result.errors).toHaveLength(0);

    const searchResults = await hybridSearch({
      query: 'installation prerequisites',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(searchResults.length).toBeGreaterThan(0);
  }, 60_000);

  it('generates summaries during ingest with test provider', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'overview.md'),
      '# System Overview\n\nThis system manages work orders for maintenance tracking.\n\n## Features\n\nAutomatic scheduling, assignment, and completion tracking.',
    );

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'headers' },
      summaries: { enabled: true, provider: 'test', model: 'test' },
    });

    const result = await ingestDirectory({
      docsDir,
      collectionName: 'test-summaries',
      profile,
      generateSummaries: true,
    });
    expect(result.documentsIngested).toBe(1);

    const db = getDatabase();
    const chunks = db.prepare(
      'SELECT summary, summary_model FROM chunks WHERE summary IS NOT NULL',
    ).all() as Array<Record<string, unknown>>;
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0]?.['summary_model']).toBe('test');
  }, 60_000);

  it('search preview uses summary when available', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'auth.md'),
      '# Authentication\n\nSSO login is required for all users.',
    );

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'single' },
      summaries: { enabled: true, provider: 'test', model: 'test' },
    });

    await ingestDirectory({
      docsDir,
      collectionName: 'test-preview',
      profile,
      generateSummaries: true,
    });

    const results = await hybridSearch({
      query: 'SSO authentication',
      limit: 5,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(results.length).toBeGreaterThan(0);

    // Verify summaries were stored in the DB
    const db = getDatabase();
    const summaryRows = db.prepare(
      'SELECT summary FROM chunks WHERE summary IS NOT NULL',
    ).all() as Array<{ summary: string }>;
    expect(summaryRows.length).toBeGreaterThan(0);
    expect(summaryRows[0]?.summary).toMatch(/^Summary:/);

    // When a chunk result surfaces (not deduped by doc-level result),
    // its preview should come from the generated summary
    const chunkResult = results.find((r) => r.entityType === 'chunk');
    if (chunkResult !== undefined) {
      expect(chunkResult.preview).toMatch(/^Summary:/);
    }
  }, 60_000);
});
