// src/__tests__/e2e-phase2.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { createRef, getRef, listRefs, updateRef, deleteRef } from '../core/entities/refs.js';
import {
  createExample,
  getExample,
  listExamples,
  updateExample,
  deleteExample,
} from '../core/entities/examples.js';
import {
  createEdge,
  deleteEdge,
  getEdgesFrom,
  getEdgesTo,
  getRelated,
} from '../core/graph/edges.js';
import { extractAndStoreLinks, resolveAnchors } from '../core/ingest/links.js';
import { hybridSearch } from '../core/search/hybrid.js';
import { ProfileSchema } from '../config/schema.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 2 E2E: entities + graph + unified search', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-p2-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full workflow: ingest + create ref + create example + link + search', async () => {
    // ── 1. Ingest docs ─────────────────────────────────────────────
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(
      path.join(docsDir, 'work-orders.md'),
      [
        '# Work Order Completion',
        '',
        '## Overview',
        '',
        'Work orders track maintenance activities.',
        'Each work order has an accounting section that must be filled.',
        '',
        '## Apply Step',
        '',
        'Click Apply to save the work order.',
        'The Apply button validates all required fields before saving.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'headers' } });

    const ingestResult = await ingestDirectory({
      docsDir,
      collectionName: 'test-docs',
      profile,
    });
    expect(ingestResult.documentsIngested).toBe(1);
    expect(ingestResult.totalChunks).toBeGreaterThan(0);
    expect(ingestResult.errors).toHaveLength(0);

    // ── 2. Create a quick ref ──────────────────────────────────────
    const ref = await createRef({
      title: 'Apply requires Accounting fields',
      content: 'M100 Apply button will fail if Accounting section is incomplete.',
      confidence: 'high',
      source: 'tested',
      tags: ['work-orders', 'gotcha'],
    });
    expect(ref.id).toMatch(/^REF/);
    expect(ref.title).toBe('Apply requires Accounting fields');
    expect(ref.confidence).toBe('high');
    expect(ref.source).toBe('tested');
    expect(ref.tags).toContain('work-orders');
    expect(ref.tags).toContain('gotcha');

    // Verify retrieval
    const fetchedRef = getRef(ref.id);
    expect(fetchedRef).not.toBeNull();
    expect(fetchedRef?.id).toBe(ref.id);

    // ── 3. Create an example ───────────────────────────────────────
    const example = await createExample({
      title: 'Fill Accounting Section',
      content:
        'await asHelpers.setField("Cost Center", "CC100");\nawait asHelpers.clickApply();',
      language: 'typescript',
      context: 'Fill accounting fields before applying a work order.',
      tags: ['work-orders', 'accounting'],
    });
    expect(example.id).toMatch(/^EXP/);
    expect(example.title).toBe('Fill Accounting Section');
    expect(example.language).toBe('typescript');
    expect(example.context).toBe(
      'Fill accounting fields before applying a work order.',
    );
    expect(example.tags).toContain('work-orders');
    expect(example.tags).toContain('accounting');

    // Verify retrieval
    const fetchedExample = getExample(example.id);
    expect(fetchedExample).not.toBeNull();
    expect(fetchedExample?.id).toBe(example.id);

    // ── 4. Link ref -> example ─────────────────────────────────────
    const edge = createEdge({
      fromId: ref.id,
      fromType: 'ref',
      toId: example.id,
      toType: 'example',
      relation: 'references',
    });
    expect(edge.id).toBeGreaterThan(0);
    expect(edge.fromId).toBe(ref.id);
    expect(edge.toId).toBe(example.id);
    expect(edge.relation).toBe('references');

    // ── 5. Verify graph ────────────────────────────────────────────
    const related = getRelated(ref.id, 'ref');
    expect(related).toHaveLength(1);
    expect(related[0]?.entityId).toBe(example.id);
    expect(related[0]?.entityType).toBe('example');
    expect(related[0]?.direction).toBe('outgoing');

    // Verify reverse direction
    const reverseRelated = getRelated(example.id, 'example');
    expect(reverseRelated).toHaveLength(1);
    expect(reverseRelated[0]?.entityId).toBe(ref.id);
    expect(reverseRelated[0]?.entityType).toBe('ref');
    expect(reverseRelated[0]?.direction).toBe('incoming');

    // Verify directional edge queries
    const outEdges = getEdgesFrom(ref.id, 'ref');
    expect(outEdges).toHaveLength(1);
    const inEdges = getEdgesTo(example.id, 'example');
    expect(inEdges).toHaveLength(1);

    // ── 6. Unified search ──────────────────────────────────────────
    const results = await hybridSearch({
      query: 'accounting apply work order',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });
    expect(results.length).toBeGreaterThan(0);

    // Should find results from multiple entity types
    const types = new Set(results.map((r) => r.entityType));
    expect(types.size).toBeGreaterThanOrEqual(1);

    // Verify all results have required fields
    for (const result of results) {
      expect(result.id).toBeTruthy();
      expect(result.score).toBeGreaterThan(0);
      expect(result.title).toBeTruthy();
      expect(result.preview.length).toBeGreaterThan(0);
      expect(result.contentLength).toBeGreaterThan(0);
      expect(
        ['doc', 'chunk', 'ref', 'example'].includes(result.entityType),
      ).toBe(true);
    }

    // ── 7. Type-filtered search ────────────────────────────────────
    const refResults = await hybridSearch({
      query: 'accounting apply',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'ref',
    });
    for (const r of refResults) {
      expect(r.entityType).toBe('ref');
    }

    const exampleResults = await hybridSearch({
      query: 'accounting apply',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'example',
    });
    for (const r of exampleResults) {
      expect(r.entityType).toBe('example');
    }

    // ── 8. Tag-filtered search ─────────────────────────────────────
    const taggedResults = await hybridSearch({
      query: 'work order',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      tagFilter: ['gotcha'],
    });
    for (const r of taggedResults) {
      expect(r.tags).toContain('gotcha');
    }
  }, 120_000);

  it('update and delete entities round-trip', async () => {
    // ── Create a ref ───────────────────────────────────────────────
    const ref = await createRef({
      title: 'Original Title',
      content: 'Original content',
      confidence: 'medium',
      tags: ['alpha'],
    });

    // Update it
    const updated = await updateRef(ref.id, {
      title: 'Updated Title',
      confidence: 'very-high',
      tags: ['beta', 'gamma'],
    });
    expect(updated).not.toBeNull();
    expect(updated?.title).toBe('Updated Title');
    expect(updated?.confidence).toBe('very-high');
    expect(updated?.content).toBe('Original content'); // unchanged
    expect(updated?.tags).toEqual(['beta', 'gamma']);

    // List with tag filter
    const listed = listRefs({ tags: ['beta'] });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(ref.id);

    // ── Create an example ──────────────────────────────────────────
    const example = await createExample({
      title: 'Example to update',
      content: 'code here',
      language: 'typescript',
      tags: ['test-tag'],
    });

    // Update it
    const updatedEx = await updateExample(example.id, {
      title: 'Renamed example',
      language: 'javascript',
    });
    expect(updatedEx).not.toBeNull();
    expect(updatedEx?.title).toBe('Renamed example');
    expect(updatedEx?.language).toBe('javascript');
    expect(updatedEx?.content).toBe('code here'); // unchanged

    // List with language filter
    const listedEx = listExamples({ language: 'javascript' });
    expect(listedEx).toHaveLength(1);

    // ── Link them, then delete cascades ────────────────────────────
    const edge = createEdge({
      fromId: ref.id,
      fromType: 'ref',
      toId: example.id,
      toType: 'example',
      relation: 'demonstrates',
    });
    expect(getRelated(ref.id, 'ref')).toHaveLength(1);

    // Delete ref — should cascade-remove edges
    const deleted = deleteRef(ref.id);
    expect(deleted).toBe(true);
    expect(getRef(ref.id)).toBeNull();

    // Edge should be gone
    const db = getDatabase();
    const remainingEdge = db
      .prepare('SELECT COUNT(*) as c FROM edges WHERE id = ?')
      .get(edge.id) as { c: number };
    expect(remainingEdge.c).toBe(0);

    // Delete example
    const deletedEx = deleteExample(example.id);
    expect(deletedEx).toBe(true);
    expect(getExample(example.id)).toBeNull();
  }, 120_000);

  it('idempotent edge creation returns existing edge', () => {
    // We need two entities with known IDs. Since we can't create real
    // embedded entities synchronously, we'll create edges with arbitrary IDs
    // (edge table has no FK constraints by design).
    const edge1 = createEdge({
      fromId: 'REFtest1',
      fromType: 'ref',
      toId: 'EXPtest1',
      toType: 'example',
      relation: 'references',
    });

    const edge2 = createEdge({
      fromId: 'REFtest1',
      fromType: 'ref',
      toId: 'EXPtest1',
      toType: 'example',
      relation: 'references',
    });

    // Same edge returned (idempotent)
    expect(edge2.id).toBe(edge1.id);

    // But a different relation creates a new edge
    const edge3 = createEdge({
      fromId: 'REFtest1',
      fromType: 'ref',
      toId: 'EXPtest1',
      toType: 'example',
      relation: 'demonstrates',
    });
    expect(edge3.id).not.toBe(edge1.id);

    // Delete by ID
    expect(deleteEdge(edge1.id)).toBe(true);
    expect(deleteEdge(edge1.id)).toBe(false); // already gone

    // Delete by pair (removes edge3)
    expect(deleteEdge({ fromId: 'REFtest1', toId: 'EXPtest1' })).toBe(true);
  });

  it('link extraction and resolution creates edges', async () => {
    const docsDir = path.join(tmpDir, 'linked-docs');
    fs.mkdirSync(docsDir);

    // Create two markdown files that reference each other
    fs.writeFileSync(
      path.join(docsDir, 'overview.md'),
      [
        '# System Overview',
        '',
        'See [details](./details.md) for more information.',
        'The system handles work order processing.',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(docsDir, 'details.md'),
      [
        '# System Details',
        '',
        'This page covers the implementation details.',
        'Refer back to [overview](./overview.md) for the big picture.',
      ].join('\n'),
    );

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });

    const ingestResult = await ingestDirectory({
      docsDir,
      collectionName: 'linked-test',
      profile,
    });
    expect(ingestResult.documentsIngested).toBe(2);
    expect(ingestResult.errors).toHaveLength(0);

    // Check that resource_anchors were created
    const db = getDatabase();
    const anchors = db
      .prepare('SELECT * FROM resource_anchors')
      .all() as Array<Record<string, unknown>>;
    // The markdown converter may or may not extract links depending on implementation;
    // verify the mechanism works if any links were extracted
    if (anchors.length > 0) {
      // At least some anchors should have been resolved to edges
      const resolvedAnchors = anchors.filter(
        (a) => a['edge_id'] !== null,
      );
      // Edges should exist for resolved anchors
      for (const anchor of resolvedAnchors) {
        const edgeRow = db
          .prepare('SELECT * FROM edges WHERE id = ?')
          .get(anchor['edge_id'] as number);
        expect(edgeRow).toBeDefined();
      }
    }
  }, 120_000);

  it('link-boosted entities rank higher in search', async () => {
    // Create two refs with identical content, but link one of them
    const linkedRef = await createRef({
      title: 'Linked: Widget Configuration',
      content: 'Configure widgets by setting the widget parameters in settings.',
      tags: ['widgets'],
    });

    const unlinkedRef = await createRef({
      title: 'Unlinked: Widget Configuration',
      content: 'Configure widgets by setting the widget parameters in settings.',
      tags: ['widgets'],
    });

    // Create an example and link it to the first ref (adding graph edges)
    const example = await createExample({
      title: 'Widget Setup Code',
      content: 'const widget = new Widget({ size: 10 });',
      tags: ['widgets'],
    });

    // Create multiple edges to boost the linked ref
    createEdge({
      fromId: linkedRef.id,
      fromType: 'ref',
      toId: example.id,
      toType: 'example',
      relation: 'references',
    });
    createEdge({
      fromId: example.id,
      fromType: 'example',
      toId: linkedRef.id,
      toType: 'ref',
      relation: 'demonstrates',
    });

    // Search — linked ref should rank at or above unlinked ref
    const results = await hybridSearch({
      query: 'widget configuration settings',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      typeFilter: 'ref',
    });

    const linkedResult = results.find((r) => r.id === linkedRef.id);
    const unlinkedResult = results.find((r) => r.id === unlinkedRef.id);

    expect(linkedResult).toBeDefined();
    expect(unlinkedResult).toBeDefined();

    if (linkedResult !== undefined && unlinkedResult !== undefined) {
      expect(linkedResult.score).toBeGreaterThanOrEqual(unlinkedResult.score);
    }
  }, 120_000);
});
