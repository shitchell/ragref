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
});
