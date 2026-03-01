// src/core/graph/__tests__/edges.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createEdge, deleteEdge, getEdgesFrom, getEdgesTo, getRelated } from '../edges.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Graph edge CRUD', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-edges-'));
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

  it('creates an edge between two entities', () => {
    const edge = createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    expect(edge.id).toBeGreaterThan(0);
    expect(edge.fromId).toBe('DOC01AAAAAAAAAAAAAAAAAAAAAAA');
    expect(edge.relation).toBe('references');
  });

  it('prevents duplicate edges (idempotent)', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    const edge2 = createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    expect(edge2.id).toBeGreaterThan(0);
    const edges = getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc');
    expect(edges).toHaveLength(1);
  });

  it('allows different relations between same entities', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'related_to',
    });
    const edges = getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc');
    expect(edges).toHaveLength(2);
  });

  it('gets edges from an entity', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'EXP01CCCCCCCCCCCCCCCCCCCCCCC',
      toType: 'example',
      relation: 'demonstrates',
    });
    const edges = getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc');
    expect(edges).toHaveLength(2);
  });

  it('gets edges to an entity', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    const edges = getEdgesTo('REF01BBBBBBBBBBBBBBBBBBBBBBB', 'ref');
    expect(edges).toHaveLength(1);
    expect(edges[0]?.fromId).toBe('DOC01AAAAAAAAAAAAAAAAAAAAAAA');
  });

  it('filters edges by relation type', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'EXP01CCCCCCCCCCCCCCCCCCCCCCC',
      toType: 'example',
      relation: 'demonstrates',
    });
    const edges = getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc', { relation: 'references' });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.toType).toBe('ref');
  });

  it('gets all related entity IDs (bidirectional)', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    createEdge({
      fromId: 'EXP01CCCCCCCCCCCCCCCCCCCCCCC',
      fromType: 'example',
      toId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      toType: 'doc',
      relation: 'demonstrates',
    });
    const related = getRelated('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc');
    expect(related).toHaveLength(2);
    const relatedIds = related.map((r) => r.entityId);
    expect(relatedIds).toContain('REF01BBBBBBBBBBBBBBBBBBBBBBB');
    expect(relatedIds).toContain('EXP01CCCCCCCCCCCCCCCCCCCCCCC');
  });

  it('deletes an edge by ID', () => {
    const edge = createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    const deleted = deleteEdge(edge.id);
    expect(deleted).toBe(true);
    expect(getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc')).toHaveLength(0);
  });

  it('deletes edges between two specific entities', () => {
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'references',
    });
    createEdge({
      fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      fromType: 'doc',
      toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
      toType: 'ref',
      relation: 'related_to',
    });
    const count = deleteEdge({ fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA', toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB' });
    expect(count).toBe(true);
    expect(getEdgesFrom('DOC01AAAAAAAAAAAAAAAAAAAAAAA', 'doc')).toHaveLength(0);
  });

  it('returns false when deleting a non-existent edge by ID', () => {
    const deleted = deleteEdge(999);
    expect(deleted).toBe(false);
  });

  it('returns false when deleting edges between unlinked entities', () => {
    const deleted = deleteEdge({ fromId: 'NONEXISTENT1', toId: 'NONEXISTENT2' });
    expect(deleted).toBe(false);
  });

  it('rejects invalid entity types', () => {
    expect(() =>
      createEdge({
        fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
        fromType: 'invalid' as never,
        toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
        toType: 'ref',
        relation: 'references',
      }),
    ).toThrow();
  });

  it('rejects invalid relation types', () => {
    expect(() =>
      createEdge({
        fromId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
        fromType: 'doc',
        toId: 'REF01BBBBBBBBBBBBBBBBBBBBBBB',
        toType: 'ref',
        relation: 'invalid_relation' as never,
      }),
    ).toThrow();
  });
});
