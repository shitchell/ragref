// src/mcp/__tests__/resources.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../../core/db/connection.js';
import { ingestFile } from '../../core/ingest/pipeline.js';
import { createRef } from '../../core/entities/refs.js';
import { createExample } from '../../core/entities/examples.js';
import { ProfileSchema } from '../../config/schema.js';
import {
  handleCollectionsList,
  handleCollectionDetail,
  handleEntityResource,
} from '../resources.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('MCP resources', () => {
  let tmpDir: string;
  let docId: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-mcp-resources-'));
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

  // ── Collections list ──────────────────────────────────────────────

  describe('handleCollectionsList', () => {
    it('returns all collections as JSON', () => {
      const result = handleCollectionsList();

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.uri).toBe('ragref://collections');
      expect(result.contents[0]!.mimeType).toBe('application/json');

      const parsed = JSON.parse(result.contents[0]!.text!) as Array<{ name: string; documentCount: number }>;
      expect(parsed.length).toBeGreaterThanOrEqual(1);
      expect(parsed.some((c) => c.name === 'test-col')).toBe(true);
    });

    it('includes document and chunk counts', () => {
      const result = handleCollectionsList();
      const parsed = JSON.parse(result.contents[0]!.text!) as Array<{ name: string; documentCount: number; chunkCount: number }>;
      const testCol = parsed.find((c) => c.name === 'test-col');

      expect(testCol).toBeDefined();
      expect(testCol!.documentCount).toBeGreaterThanOrEqual(1);
      expect(testCol!.chunkCount).toBeGreaterThanOrEqual(1);
    });
  });

  // ── Collection detail ─────────────────────────────────────────────

  describe('handleCollectionDetail', () => {
    it('returns detailed info for an existing collection', () => {
      const result = handleCollectionDetail('test-col');

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('application/json');

      const parsed = JSON.parse(result.contents[0]!.text!) as {
        name: string;
        documentCount: number;
        chunkCount: number;
        totalContentLength: number;
        formats: string[];
      };
      expect(parsed.name).toBe('test-col');
      expect(parsed.documentCount).toBeGreaterThanOrEqual(1);
      expect(parsed.totalContentLength).toBeGreaterThan(0);
      expect(parsed.formats).toContain('markdown');
    });

    it('returns error for nonexistent collection', () => {
      const result = handleCollectionDetail('nonexistent');

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('text/plain');
      expect(result.contents[0]!.text).toContain('Collection not found');
    });
  });

  // ── Entity resource ───────────────────────────────────────────────

  describe('handleEntityResource', () => {
    it('returns document data for a doc ID', () => {
      const result = handleEntityResource(docId);

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('application/json');

      const parsed = JSON.parse(result.contents[0]!.text!) as { id: string; title: string; collectionName: string };
      expect(parsed.id).toBe(docId);
      expect(parsed.title).toBeDefined();
      expect(parsed.collectionName).toBe('test-col');
    });

    it('returns chunk data for a chunk ID', () => {
      const chunkId = `${docId}.0`;
      const result = handleEntityResource(chunkId);

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('application/json');

      const parsed = JSON.parse(result.contents[0]!.text!) as { id: string; documentId: string; chunkIndex: number };
      expect(parsed.id).toBe(chunkId);
      expect(parsed.documentId).toBe(docId);
      expect(parsed.chunkIndex).toBe(0);
    });

    it('returns ref data for a ref ID', async () => {
      const ref = await createRef({
        title: 'Resource Test Ref',
        content: 'Ref content for resource testing.',
        confidence: 'high',
        source: 'tested',
        tags: ['resource-test'],
      });

      const result = handleEntityResource(ref.id);

      expect(result.contents).toHaveLength(1);
      const parsed = JSON.parse(result.contents[0]!.text!) as { id: string; title: string; tags: string[] };
      expect(parsed.id).toBe(ref.id);
      expect(parsed.title).toBe('Resource Test Ref');
      expect(parsed.tags).toContain('resource-test');
    }, 60_000);

    it('returns example data for an example ID', async () => {
      const example = await createExample({
        title: 'Resource Test Example',
        content: 'const x = 42;',
        language: 'typescript',
        context: 'Test context',
        tags: ['example-test'],
      });

      const result = handleEntityResource(example.id);

      expect(result.contents).toHaveLength(1);
      const parsed = JSON.parse(result.contents[0]!.text!) as {
        id: string;
        title: string;
        language: string;
        context: string;
        tags: string[];
      };
      expect(parsed.id).toBe(example.id);
      expect(parsed.title).toBe('Resource Test Example');
      expect(parsed.language).toBe('typescript');
      expect(parsed.context).toBe('Test context');
      expect(parsed.tags).toContain('example-test');
    }, 60_000);

    it('returns error for unknown entity type', () => {
      const result = handleEntityResource('UNKNOWN123');

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('text/plain');
      expect(result.contents[0]!.text).toContain('Unknown entity type');
    });

    it('returns error for nonexistent entity', () => {
      const result = handleEntityResource('DOC01JMNOTREAL000000000000');

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]!.mimeType).toBe('text/plain');
      expect(result.contents[0]!.text).toContain('not found');
    });
  });
});
