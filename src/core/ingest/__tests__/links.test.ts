// src/core/ingest/__tests__/links.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { extractAndStoreLinks, resolveAnchors } from '../links.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Link extraction', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-links-'));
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

  it('stores resource anchors from extracted links', () => {
    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [
        { path: './other.md', fragment: null, text: 'other doc' },
        { path: './guide.md', fragment: 'install', text: 'install section' },
      ],
    });

    const db = getDatabase();
    const anchors = db
      .prepare('SELECT * FROM resource_anchors WHERE from_id = ? ORDER BY id')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;

    expect(anchors).toHaveLength(2);
    expect(anchors[0]?.['to_path']).toBe('./other.md');
    expect(anchors[0]?.['to_fragment']).toBe('');
    expect(anchors[1]?.['to_path']).toBe('./guide.md');
    expect(anchors[1]?.['to_fragment']).toBe('install');
  });

  it('resolves anchors to edges when target document exists', () => {
    const db = getDatabase();

    // Insert a collection and a target document
    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test-docs');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('DOC01BBBBBBBBBBBBBBBBBBBBBBB', 'test-docs', 'Other', 'other.md', 'content', 'hash1', 'markdown');

    // Store an anchor pointing to the target
    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [{ path: './other.md', fragment: null, text: 'other doc' }],
    });

    // Resolve — should create an edge
    const resolved = resolveAnchors('test-docs');
    expect(resolved).toBe(1);

    const edges = db
      .prepare('SELECT * FROM edges WHERE from_id = ?')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;
    expect(edges).toHaveLength(1);
    expect(edges[0]?.['to_id']).toBe('DOC01BBBBBBBBBBBBBBBBBBBBBBB');
    expect(edges[0]?.['relation']).toBe('references');
  });

  it('leaves anchors unresolved when target not found', () => {
    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [{ path: './missing.md', fragment: null, text: 'missing' }],
    });

    const db = getDatabase();
    const anchors = db
      .prepare('SELECT * FROM resource_anchors WHERE from_id = ?')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;

    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.['edge_id']).toBeNull();
  });

  it('does not duplicate anchors on re-insert (UNIQUE constraint)', () => {
    const linkData = {
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc' as const,
      collectionName: 'test-docs',
      links: [{ path: './other.md', fragment: null, text: 'other doc' }],
    };

    extractAndStoreLinks(linkData);
    extractAndStoreLinks(linkData);

    const db = getDatabase();
    const anchors = db
      .prepare('SELECT * FROM resource_anchors WHERE from_id = ?')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;

    expect(anchors).toHaveLength(1);
  });

  it('updates anchor edge_id after resolution', () => {
    const db = getDatabase();

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test-docs');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('DOC01BBBBBBBBBBBBBBBBBBBBBBB', 'test-docs', 'Other', 'other.md', 'content', 'hash1', 'markdown');

    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [{ path: './other.md', fragment: null, text: 'other doc' }],
    });

    resolveAnchors('test-docs');

    const anchor = db
      .prepare('SELECT * FROM resource_anchors WHERE from_id = ?')
      .get('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Record<string, unknown>;

    expect(anchor['edge_id']).not.toBeNull();
    expect(typeof anchor['edge_id']).toBe('number');
  });

  it('resolves anchors with subdirectory paths', () => {
    const db = getDatabase();

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test-docs');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('DOC01CCCCCCCCCCCCCCCCCCCCCCC', 'test-docs', 'Deep', 'sub/deep.md', 'content', 'hash2', 'markdown');

    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [{ path: './sub/deep.md', fragment: 'section', text: 'deep doc' }],
    });

    const resolved = resolveAnchors('test-docs');
    expect(resolved).toBe(1);

    const edges = db
      .prepare('SELECT * FROM edges WHERE from_id = ?')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;
    expect(edges).toHaveLength(1);
    expect(edges[0]?.['to_id']).toBe('DOC01CCCCCCCCCCCCCCCCCCCCCCC');
  });

  it('does not re-resolve already-resolved anchors', () => {
    const db = getDatabase();

    db.prepare('INSERT INTO collections (name) VALUES (?)').run('test-docs');
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('DOC01BBBBBBBBBBBBBBBBBBBBBBB', 'test-docs', 'Other', 'other.md', 'content', 'hash1', 'markdown');

    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [{ path: './other.md', fragment: null, text: 'other doc' }],
    });

    const first = resolveAnchors('test-docs');
    expect(first).toBe(1);

    // Second call should resolve 0 since the anchor already has an edge_id
    const second = resolveAnchors('test-docs');
    expect(second).toBe(0);
  });

  it('handles empty links array gracefully', () => {
    extractAndStoreLinks({
      entityId: 'DOC01AAAAAAAAAAAAAAAAAAAAAAA',
      entityType: 'doc',
      collectionName: 'test-docs',
      links: [],
    });

    const db = getDatabase();
    const anchors = db
      .prepare('SELECT * FROM resource_anchors WHERE from_id = ?')
      .all('DOC01AAAAAAAAAAAAAAAAAAAAAAA') as Array<Record<string, unknown>>;

    expect(anchors).toHaveLength(0);
  });
});
