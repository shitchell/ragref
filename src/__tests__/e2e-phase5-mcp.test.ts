// src/__tests__/e2e-phase5-mcp.test.ts — Phase 5 MCP server lifecycle E2E test
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../core/db/connection.js';
import { ingestFile } from '../core/ingest/pipeline.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import { createRagrefMcpServer, SERVER_INSTRUCTIONS } from '../mcp/server.js';
import {
  registerReadTools,
  registerCrudTools,
  handleSearch,
  handleRefAdd,
  handleRefSearch,
  handleCollections,
  handleStats,
} from '../mcp/tools.js';
import { registerResources, handleCollectionsList } from '../mcp/resources.js';
import {
  registerPrompts,
  handleResearchPrompt,
  handleDocumentPatternPrompt,
  handleDocumentExamplePrompt,
} from '../mcp/prompts.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 5 E2E: MCP server lifecycle', () => {
  let tmpDir: string;
  let docsDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p5-mcp-'));
    docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);

    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full MCP server lifecycle: assemble, ingest, search, CRUD, resources, prompts', async () => {
    const config = DEFAULT_CONFIG;

    // ── 1. Ingest a doc so the DB has searchable content ────────────
    const docPath = path.join(docsDir, 'vibration-analysis.md');
    fs.writeFileSync(
      docPath,
      [
        '# Vibration Analysis Guide',
        '',
        '## Overview',
        '',
        'Vibration analysis detects bearing faults before catastrophic failure.',
        'Sensors mounted on bearing housings measure acceleration in mm/s.',
        '',
        '## Measurement Procedure',
        '',
        'Take baseline readings on new equipment.',
        'Compare subsequent readings against the baseline to track degradation.',
        'Alert thresholds are typically set at 2x baseline amplitude.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });
    const ingestResult = await ingestFile({
      filePath: docPath,
      collectionName: 'mcp-test',
      docsDir,
      profile,
      tags: ['vibration', 'maintenance'],
      version: '1.0.0',
      versionScheme: 'semver',
    });

    expect(ingestResult.documentId).toBeTruthy();
    expect(ingestResult.chunkCount).toBeGreaterThan(0);

    // ── 2. Create the MCP server and register everything ───────────
    const server = createRagrefMcpServer();
    registerReadTools(server, config);
    registerCrudTools(server, config);
    registerResources(server);
    registerPrompts(server);

    // Server was created without throwing — registration succeeded.

    // ── 3. Call handleSearch — verify results come back ─────────────
    const searchResult = await handleSearch(
      { query: 'vibration bearing analysis' },
      config,
    );

    expect(searchResult.isError).toBeUndefined();
    expect(searchResult.content).toHaveLength(1);
    expect(searchResult.content[0]?.type).toBe('text');

    const searchData = JSON.parse(searchResult.content[0]!.text as string) as unknown[];
    expect(searchData.length).toBeGreaterThan(0);

    // ── 4. Call handleRefAdd — create a ref ─────────────────────────
    const refResult = await handleRefAdd({
      title: 'Bearing fault detection threshold',
      content: 'Set alert threshold at 2x baseline amplitude for bearing vibration monitoring.',
      confidence: 'high',
      source: 'documented',
      tags: ['vibration', 'bearings'],
    });

    expect(refResult.isError).toBeUndefined();
    expect(refResult.content).toHaveLength(1);
    expect(refResult.content[0]?.type).toBe('text');

    const refData = JSON.parse(refResult.content[0]!.text as string) as Record<string, unknown>;
    expect(refData['id']).toBeTruthy();
    expect((refData['id'] as string).startsWith('REF')).toBe(true);
    expect(refData['title']).toBe('Bearing fault detection threshold');

    // ── 5. Call handleRefSearch — find the ref we just created ──────
    const refSearchResult = await handleRefSearch(
      { query: 'bearing fault threshold vibration' },
      config,
    );

    expect(refSearchResult.isError).toBeUndefined();
    const refSearchData = JSON.parse(
      refSearchResult.content[0]!.text as string,
    ) as Array<Record<string, unknown>>;
    expect(refSearchData.length).toBeGreaterThan(0);

    // The ref we created should appear in results
    const foundRef = refSearchData.find((r) => r['id'] === refData['id']);
    expect(foundRef).toBeDefined();

    // ── 6. Call handleCollections — verify collection listed ────────
    const collectionsResult = await handleCollections();

    expect(collectionsResult.isError).toBeUndefined();
    const collectionsData = JSON.parse(
      collectionsResult.content[0]!.text as string,
    ) as Array<Record<string, unknown>>;
    expect(collectionsData.length).toBeGreaterThan(0);

    const mcpCollection = collectionsData.find((c) => c['name'] === 'mcp-test');
    expect(mcpCollection).toBeDefined();
    expect(mcpCollection!['documentCount']).toBe(1);

    // ── 7. Call handleStats — verify counts match expectations ──────
    const statsResult = await handleStats();

    expect(statsResult.isError).toBeUndefined();
    const statsData = JSON.parse(
      statsResult.content[0]!.text as string,
    ) as Record<string, number>;

    expect(statsData['collections']).toBe(1);
    expect(statsData['documents']).toBe(1);
    expect(statsData['chunks']).toBeGreaterThan(0);
    expect(statsData['refs']).toBe(1);
    expect(statsData['examples']).toBe(0);
    expect(statsData['edges']).toBe(0);

    // ── 8. Verify SERVER_INSTRUCTIONS text is not empty ─────────────
    expect(SERVER_INSTRUCTIONS).toBeTruthy();
    expect(SERVER_INSTRUCTIONS.length).toBeGreaterThan(100);
    expect(SERVER_INSTRUCTIONS).toContain('Quick Reference');

    // ── 9. Verify resource handlers work with real data ─────────────
    const collectionsListResource = handleCollectionsList();
    expect(collectionsListResource.contents).toHaveLength(1);
    expect(collectionsListResource.contents[0]?.mimeType).toBe('application/json');

    const resourceData = JSON.parse(
      collectionsListResource.contents[0]!.text as string,
    ) as unknown[];
    expect(resourceData.length).toBeGreaterThan(0);

    // ── 10. Verify prompt handlers return well-formed results ───────
    const researchPrompt = handleResearchPrompt({ topic: 'vibration analysis' });
    expect(researchPrompt.messages).toHaveLength(1);
    expect(researchPrompt.messages[0]?.role).toBe('user');
    expect(researchPrompt.messages[0]?.content).toHaveProperty('text');

    const patternPrompt = handleDocumentPatternPrompt({
      title: 'Test pattern',
      content: 'Test content',
    });
    expect(patternPrompt.messages).toHaveLength(1);
    expect(patternPrompt.messages[0]?.role).toBe('user');

    const examplePrompt = handleDocumentExamplePrompt({
      title: 'Test example',
      content: 'const x = 1;',
      language: 'typescript',
    });
    expect(examplePrompt.messages).toHaveLength(1);
    expect(examplePrompt.messages[0]?.role).toBe('user');
  }, 120_000);
});
