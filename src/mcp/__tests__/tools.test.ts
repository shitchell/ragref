// src/mcp/__tests__/tools.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { ingestFile } from '../../core/ingest/pipeline.js';
import { createRef } from '../../core/entities/refs.js';
import { createExample } from '../../core/entities/examples.js';
import { createEdge } from '../../core/graph/edges.js';
import { ProfileSchema } from '../../config/schema.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';
import {
  handleSearch,
  handleShow,
  handleRelated,
  handleCollections,
  handleStats,
  handleRefAdd,
  handleRefSearch,
  handleExampleAdd,
  handleExampleSearch,
  handleIngestFile,
  handleGraphLink,
  handleEvalRun,
  handleEvalCompare,
  handleEvalReport,
} from '../tools.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('MCP read tools', () => {
  let tmpDir: string;
  let docId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mcp-tools-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'work-orders.md'),
      '# Work Orders\n\nWork order management involves creating, scheduling, and completing maintenance tasks.',
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    const { getDatabase } = await import('../../core/db/connection.js');
    const db = getDatabase();
    db.prepare('INSERT OR IGNORE INTO collections (name) VALUES (?)').run('test-col');

    const result = await ingestFile({
      filePath: path.join(docsDir, 'work-orders.md'),
      collectionName: 'test-col',
      docsDir,
      profile,
    });
    docId = result.documentId;
  }, 120_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── search ────────────────────────────────────────────────────────

  describe('handleSearch', () => {
    it('returns results for a matching query', async () => {
      const result = await handleSearch(
        { query: 'work orders' },
        DEFAULT_CONFIG,
      );

      expect(result.content).toHaveLength(1);
      expect(result.content[0]!.type).toBe('text');

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed.length).toBeGreaterThan(0);
    }, 60_000);

    it('respects collection filter', async () => {
      const result = await handleSearch(
        { query: 'work orders', collection: 'nonexistent' },
        DEFAULT_CONFIG,
      );

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed).toHaveLength(0);
    }, 60_000);

    it('respects type filter', async () => {
      // Create a ref so there are multiple entity types
      await createRef({
        title: 'Work Order Tip',
        content: 'Always check the work order status before scheduling.',
        confidence: 'high',
        source: 'tested',
      });

      const result = await handleSearch(
        { query: 'work orders', type: 'ref' },
        DEFAULT_CONFIG,
      );

      const parsed = JSON.parse(result.content[0]!.text) as Array<{ entityType: string }>;
      for (const item of parsed) {
        expect(item.entityType).toBe('ref');
      }
    }, 60_000);

    it('respects limit parameter', async () => {
      const result = await handleSearch(
        { query: 'work orders', limit: 1 },
        DEFAULT_CONFIG,
      );

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed.length).toBeLessThanOrEqual(1);
    }, 60_000);

    it('applies tag filter', async () => {
      const result = await handleSearch(
        { query: 'work orders', tags: ['nonexistent-tag'] },
        DEFAULT_CONFIG,
      );

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed).toHaveLength(0);
    }, 60_000);
  });

  // ── show ──────────────────────────────────────────────────────────

  describe('handleShow', () => {
    it('returns document data for a doc ID', async () => {
      const result = await handleShow({ id: docId });

      expect(result.content).toHaveLength(1);
      const parsed = JSON.parse(result.content[0]!.text) as { id: string; title: string };
      expect(parsed.id).toBe(docId);
      expect(parsed.title).toBeDefined();
    });

    it('returns chunk data for a chunk ID', async () => {
      const chunkId = `${docId}.0`;
      const result = await handleShow({ id: chunkId });

      expect(result.content).toHaveLength(1);
      const parsed = JSON.parse(result.content[0]!.text) as { id: string; documentId: string };
      expect(parsed.id).toBe(chunkId);
      expect(parsed.documentId).toBe(docId);
    });

    it('returns ref data for a ref ID', async () => {
      const ref = await createRef({
        title: 'Test Ref',
        content: 'Test content',
        confidence: 'high',
        source: 'tested',
        tags: ['test-tag'],
      });

      const result = await handleShow({ id: ref.id });

      const parsed = JSON.parse(result.content[0]!.text) as { id: string; title: string; tags: string[] };
      expect(parsed.id).toBe(ref.id);
      expect(parsed.title).toBe('Test Ref');
      expect(parsed.tags).toContain('test-tag');
    }, 60_000);

    it('returns error for unknown entity type', async () => {
      const result = await handleShow({ id: 'UNKNOWN123' });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Unknown entity type');
    });

    it('returns error for nonexistent entity', async () => {
      const result = await handleShow({ id: 'DOC01JMNOTREAL000000000000' });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('not found');
    });
  });

  // ── related ───────────────────────────────────────────────────────

  describe('handleRelated', () => {
    it('returns related entities', async () => {
      const ref = await createRef({
        title: 'Related Ref',
        content: 'Related to the document.',
        confidence: 'medium',
        source: 'observed',
      });

      createEdge({
        fromId: docId,
        fromType: 'doc',
        toId: ref.id,
        toType: 'ref',
        relation: 'related_to',
      });

      const result = await handleRelated({ id: docId });

      const parsed = JSON.parse(result.content[0]!.text) as Array<{ entityId: string }>;
      expect(parsed.length).toBeGreaterThan(0);
      expect(parsed.some((r) => r.entityId === ref.id)).toBe(true);
    }, 60_000);

    it('returns empty array when no relations exist', async () => {
      const result = await handleRelated({ id: docId });

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed).toHaveLength(0);
    });

    it('filters by relation type', async () => {
      const ref = await createRef({
        title: 'Documented Ref',
        content: 'Documents the process.',
        confidence: 'high',
        source: 'documented',
      });

      createEdge({
        fromId: docId,
        fromType: 'doc',
        toId: ref.id,
        toType: 'ref',
        relation: 'documents',
      });

      // Filter by a different relation — should find nothing
      const result = await handleRelated({ id: docId, relation: 'contradicts' });

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed).toHaveLength(0);
    }, 60_000);

    it('returns error for unknown entity type', async () => {
      const result = await handleRelated({ id: 'UNKNOWN123' });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Unknown entity type');
    });
  });

  // ── collections ───────────────────────────────────────────────────

  describe('handleCollections', () => {
    it('returns collection summaries', async () => {
      const result = await handleCollections();

      const parsed = JSON.parse(result.content[0]!.text) as Array<{ name: string; documentCount: number }>;
      expect(parsed.length).toBeGreaterThan(0);
      expect(parsed.some((c) => c.name === 'test-col')).toBe(true);

      const testCol = parsed.find((c) => c.name === 'test-col');
      expect(testCol?.documentCount).toBeGreaterThan(0);
    });
  });

  // ── stats ─────────────────────────────────────────────────────────

  describe('handleStats', () => {
    it('returns entity counts', async () => {
      const result = await handleStats();

      const parsed = JSON.parse(result.content[0]!.text) as Record<string, number>;
      expect(parsed.collections).toBeGreaterThanOrEqual(1);
      expect(parsed.documents).toBeGreaterThanOrEqual(1);
      expect(parsed.chunks).toBeGreaterThanOrEqual(1);
      expect(typeof parsed.refs).toBe('number');
      expect(typeof parsed.examples).toBe('number');
      expect(typeof parsed.edges).toBe('number');
    });

    it('counts are accurate after adding entities', async () => {
      await createRef({
        title: 'Stats Test Ref',
        content: 'For counting.',
        confidence: 'medium',
        source: 'tested',
      });

      const result = await handleStats();
      const parsed = JSON.parse(result.content[0]!.text) as Record<string, number>;
      expect(parsed.refs).toBeGreaterThanOrEqual(1);
    }, 60_000);
  });

  // ── ref_add ────────────────────────────────────────────────────────

  describe('handleRefAdd', () => {
    it('creates a ref and returns entity with REF ID', async () => {
      const result = await handleRefAdd({
        title: 'Work Order Status Tip',
        content: 'Always verify work order status before proceeding.',
        confidence: 'high',
        source: 'tested',
        tags: ['work-orders'],
      });

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);

      const parsed = JSON.parse(result.content[0]!.text) as { id: string; title: string; confidence: string; tags: string[] };
      expect(parsed.id).toMatch(/^REF/);
      expect(parsed.title).toBe('Work Order Status Tip');
      expect(parsed.confidence).toBe('high');
      expect(parsed.tags).toContain('work-orders');
    }, 60_000);

    it('uses defaults for optional fields', async () => {
      const result = await handleRefAdd({
        title: 'Minimal Ref',
        content: 'Just title and content.',
      });

      const parsed = JSON.parse(result.content[0]!.text) as { id: string; confidence: string; source: string };
      expect(parsed.id).toMatch(/^REF/);
      expect(parsed.confidence).toBe('medium');
      expect(parsed.source).toBe('inferred');
    }, 60_000);
  });

  // ── ref_search ─────────────────────────────────────────────────────

  describe('handleRefSearch', () => {
    it('finds a created ref by query', async () => {
      await createRef({
        title: 'Unique Turbine Pattern',
        content: 'Turbines require special handling during winter maintenance.',
        confidence: 'high',
        source: 'documented',
      });

      const result = await handleRefSearch(
        { query: 'turbine winter maintenance' },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      const parsed = JSON.parse(result.content[0]!.text) as Array<{ entityType: string }>;
      expect(parsed.length).toBeGreaterThan(0);
      for (const item of parsed) {
        expect(item.entityType).toBe('ref');
      }
    }, 60_000);

    it('respects tag filter', async () => {
      await createRef({
        title: 'Tagged Ref',
        content: 'Some tagged content for searching.',
        tags: ['special-tag'],
      });

      const result = await handleRefSearch(
        { query: 'tagged content', tags: ['nonexistent-tag'] },
        DEFAULT_CONFIG,
      );

      const parsed = JSON.parse(result.content[0]!.text) as unknown[];
      expect(parsed).toHaveLength(0);
    }, 60_000);
  });

  // ── example_add ────────────────────────────────────────────────────

  describe('handleExampleAdd', () => {
    it('creates an example with language set', async () => {
      const result = await handleExampleAdd({
        title: 'Login Flow Example',
        content: 'await page.fill("#username", "admin");',
        language: 'typescript',
        context: 'Use this pattern for login automation.',
        tags: ['playwright'],
      });

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);

      const parsed = JSON.parse(result.content[0]!.text) as { id: string; title: string; language: string; tags: string[] };
      expect(parsed.id).toMatch(/^EXP/);
      expect(parsed.title).toBe('Login Flow Example');
      expect(parsed.language).toBe('typescript');
      expect(parsed.tags).toContain('playwright');
    }, 60_000);

    it('defaults language to typescript', async () => {
      const result = await handleExampleAdd({
        title: 'Default Language Example',
        content: 'const x = 1;',
      });

      const parsed = JSON.parse(result.content[0]!.text) as { language: string };
      expect(parsed.language).toBe('typescript');
    }, 60_000);
  });

  // ── example_search ─────────────────────────────────────────────────

  describe('handleExampleSearch', () => {
    it('finds a created example by query', async () => {
      await createExample({
        title: 'Unique Selector Example',
        content: 'page.locator(".x-grid-tree-node-text")',
        language: 'typescript',
        context: 'ExtJS tree navigation.',
      });

      const result = await handleExampleSearch(
        { query: 'ExtJS tree selector navigation' },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      const parsed = JSON.parse(result.content[0]!.text) as Array<{ entityType: string }>;
      expect(parsed.length).toBeGreaterThan(0);
      for (const item of parsed) {
        expect(item.entityType).toBe('example');
      }
    }, 60_000);
  });

  // ── ingest_file ────────────────────────────────────────────────────

  describe('handleIngestFile', () => {
    it('ingests a file and returns documentId and chunkCount', async () => {
      const ingestDir = path.join(tmpDir, 'ingest-docs');
      fs.mkdirSync(ingestDir);
      fs.writeFileSync(
        path.join(ingestDir, 'test-ingest.md'),
        '# Test Ingest\n\nThis file is for testing the ingest_file MCP tool.',
      );

      const result = await handleIngestFile(
        {
          filePath: path.join(ingestDir, 'test-ingest.md'),
          collectionName: 'test-col',
          docsDir: ingestDir,
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);

      const parsed = JSON.parse(result.content[0]!.text) as { documentId: string; chunkCount: number; skipped: boolean };
      expect(parsed.documentId).toMatch(/^DOC/);
      expect(parsed.chunkCount).toBeGreaterThanOrEqual(1);
      expect(parsed.skipped).toBe(false);
    }, 60_000);

    it('defaults docsDir to dirname of filePath', async () => {
      const ingestDir2 = path.join(tmpDir, 'ingest-docs-2');
      fs.mkdirSync(ingestDir2);
      fs.writeFileSync(
        path.join(ingestDir2, 'auto-dir.md'),
        '# Auto Dir\n\nTesting default docsDir.',
      );

      const result = await handleIngestFile(
        {
          filePath: path.join(ingestDir2, 'auto-dir.md'),
          collectionName: 'test-col',
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      const parsed = JSON.parse(result.content[0]!.text) as { documentId: string; skipped: boolean };
      expect(parsed.documentId).toMatch(/^DOC/);
      expect(parsed.skipped).toBe(false);
    }, 60_000);
  });

  // ── graph_link ─────────────────────────────────────────────────────

  describe('handleGraphLink', () => {
    it('creates an edge between two entities', async () => {
      const ref = await createRef({
        title: 'Link Source Ref',
        content: 'Source entity for graph link test.',
        confidence: 'high',
        source: 'tested',
      });

      const example = await createExample({
        title: 'Link Target Example',
        content: 'const target = true;',
        language: 'typescript',
      });

      const result = await handleGraphLink({
        fromId: ref.id,
        toId: example.id,
        relation: 'demonstrates',
      });

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);

      const parsed = JSON.parse(result.content[0]!.text) as {
        id: number;
        fromId: string;
        fromType: string;
        toId: string;
        toType: string;
        relation: string;
      };
      expect(parsed.fromId).toBe(ref.id);
      expect(parsed.toId).toBe(example.id);
      expect(parsed.fromType).toBe('ref');
      expect(parsed.toType).toBe('example');
      expect(parsed.relation).toBe('demonstrates');
    }, 60_000);

    it('returns error for unknown fromId entity type', async () => {
      const result = await handleGraphLink({
        fromId: 'UNKNOWN123',
        toId: docId,
        relation: 'related_to',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Unknown entity type for fromId');
    });

    it('returns error for unknown toId entity type', async () => {
      const result = await handleGraphLink({
        fromId: docId,
        toId: 'BADID456',
        relation: 'related_to',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Unknown entity type for toId');
    });
  });

  // ── eval_run ──────────────────────────────────────────────────────

  describe('handleEvalRun', () => {
    it('returns scoreboard with inline gold queries', async () => {
      const result = await handleEvalRun(
        {
          queries: [
            {
              id: 'q1',
              query: 'work order management',
              expectedKeywords: [['work', 'order']],
            },
          ],
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);

      const parsed = JSON.parse(result.content[0]!.text) as {
        scoreboard: {
          configName: string;
          queryCount: number;
          recallAt: Record<string, number>;
          mrr: number;
        };
        details: Array<{
          queryId: string;
          topResults: Array<{ id: string; isGold: boolean }>;
        }>;
      };

      expect(parsed.scoreboard.configName).toBe('default');
      expect(parsed.scoreboard.queryCount).toBe(1);
      expect(parsed.scoreboard.recallAt).toBeDefined();
      expect(parsed.scoreboard.mrr).toBeGreaterThan(0);
      expect(parsed.details).toHaveLength(1);
      expect(parsed.details[0]!.queryId).toBe('q1');
      // The ingested doc has "work order" keywords, so should be a gold hit
      expect(parsed.details[0]!.topResults.some((r) => r.isGold)).toBe(true);
    }, 60_000);

    it('returns scoreboard with gold queries from file', async () => {
      const queriesFile = path.join(tmpDir, 'gold-queries.json');
      fs.writeFileSync(
        queriesFile,
        JSON.stringify([
          {
            id: 'q-file-1',
            query: 'maintenance tasks',
            expectedKeywords: [['maintenance', 'tasks']],
          },
        ]),
      );

      const result = await handleEvalRun(
        { queries: queriesFile },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();

      const parsed = JSON.parse(result.content[0]!.text) as {
        scoreboard: { queryCount: number };
        details: Array<{ queryId: string }>;
      };

      expect(parsed.scoreboard.queryCount).toBe(1);
      expect(parsed.details[0]!.queryId).toBe('q-file-1');
    }, 60_000);

    it('applies searchOverrides', async () => {
      const result = await handleEvalRun(
        {
          queries: [
            {
              id: 'q-override',
              query: 'work orders',
              expectedKeywords: [['work', 'order']],
            },
          ],
          searchOverrides: { hybrid_keyword_weight: 0.9 },
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();
      const parsed = JSON.parse(result.content[0]!.text) as {
        scoreboard: { queryCount: number };
      };
      expect(parsed.scoreboard.queryCount).toBe(1);
    }, 60_000);

    it('returns error for invalid inline queries', async () => {
      const result = await handleEvalRun(
        {
          // Cast to bypass TS — testing runtime validation
          queries: [{ id: 'bad' }] as unknown as Array<{ id: string; query: string; expectedKeywords: string[][] }>,
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Invalid queries');
    });

    it('returns error for nonexistent query file', async () => {
      const result = await handleEvalRun(
        { queries: '/nonexistent/path/gold.json' },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Invalid queries');
    });
  });

  // ── eval_compare ──────────────────────────────────────────────────

  describe('handleEvalCompare', () => {
    it('returns scoreboards for multiple search config variants', async () => {
      const result = await handleEvalCompare(
        {
          queries: [
            {
              id: 'cmp-q1',
              query: 'work order scheduling',
              expectedKeywords: [['work', 'order']],
            },
          ],
          searchOverrides: [
            { name: 'low-keyword', overrides: { hybrid_keyword_weight: 0.1 } },
            { name: 'high-keyword', overrides: { hybrid_keyword_weight: 0.9 } },
          ],
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBeUndefined();

      const parsed = JSON.parse(result.content[0]!.text) as Array<{
        configName: string;
        queryCount: number;
      }>;

      expect(parsed).toHaveLength(2);
      expect(parsed[0]!.configName).toBe('low-keyword');
      expect(parsed[1]!.configName).toBe('high-keyword');
      expect(parsed[0]!.queryCount).toBe(1);
      expect(parsed[1]!.queryCount).toBe(1);
    }, 60_000);

    it('returns error for empty searchOverrides', async () => {
      const result = await handleEvalCompare(
        {
          queries: [
            {
              id: 'cmp-q2',
              query: 'work orders',
              expectedKeywords: [['work', 'order']],
            },
          ],
          searchOverrides: [],
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('at least one config variant');
    });

    it('returns error for invalid queries', async () => {
      const result = await handleEvalCompare(
        {
          queries: [{ id: 'bad' }] as unknown as Array<{ id: string; query: string; expectedKeywords: string[][] }>,
          searchOverrides: [
            { name: 'test', overrides: { hybrid_keyword_weight: 0.5 } },
          ],
        },
        DEFAULT_CONFIG,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Invalid queries');
    });
  });

  // ── eval_report ───────────────────────────────────────────────────

  describe('handleEvalReport', () => {
    it('returns formatted scoreboard text from saved result', async () => {
      // First, create a saved result by running an eval with a results dir
      const { saveResult } = await import('../../eval/results.js');
      const resultsDir = path.join(tmpDir, 'eval-results');
      fs.mkdirSync(resultsDir);

      const savedPath = saveResult({
        id: 'eval-test-1',
        configName: 'test-config',
        timestamp: '2026-03-04T12:00:00.000Z',
        queryFile: 'inline',
        searchConfig: {},
        results: [],
        scoreboard: {
          configName: 'test-config',
          queryCount: 2,
          recallAt: { 1: 0.5, 3: 0.75, 5: 1.0, 10: 1.0 },
          mrr: 0.75,
          byTag: {},
          totalRetrievalTimeMs: 42,
        },
      }, resultsDir);

      const result = await handleEvalReport({ resultFile: savedPath });

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(result.content[0]!.type).toBe('text');

      const text = result.content[0]!.text;
      expect(text).toContain('test-config');
      expect(text).toContain('2 queries');
      expect(text).toContain('Recall@1');
      expect(text).toContain('MRR');
    });

    it('returns error for nonexistent result file', async () => {
      const result = await handleEvalReport({
        resultFile: '/nonexistent/path/result.json',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Failed to load result file');
    });
  });
});
