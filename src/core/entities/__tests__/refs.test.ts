// src/core/entities/__tests__/refs.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRef, getRef, listRefs, updateRef, deleteRef } from '../refs.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('REF entity CRUD', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-refs-'));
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

  it('creates a ref with required fields', async () => {
    const ref = await createRef({
      title: 'M100 requires Accounting',
      content: 'Must fill Accounting section before Apply on M100 page.',
    });
    expect(ref.id).toMatch(/^REF[0-9A-Z]{26}$/);
    expect(ref.title).toBe('M100 requires Accounting');
    expect(ref.confidence).toBe('medium');
    expect(ref.source).toBe('inferred');
  });

  it('creates a ref with all optional fields', async () => {
    const ref = await createRef({
      title: 'WO Completion Flow',
      content: 'Apply -> Submit -> Approve flow on M010.',
      confidence: 'high',
      source: 'tested',
      tags: ['work-management', 'm010', 'gotcha'],
    });
    expect(ref.confidence).toBe('high');
    expect(ref.source).toBe('tested');
    expect(ref.tags).toEqual(['gotcha', 'm010', 'work-management']);
  });

  it('retrieves a ref by ID', async () => {
    const created = await createRef({
      title: 'Test Ref',
      content: 'Content here.',
    });
    const fetched = getRef(created.id);
    expect(fetched).not.toBeNull();
    expect(fetched?.title).toBe('Test Ref');
    expect(fetched?.content).toBe('Content here.');
  });

  it('returns null for nonexistent ref', () => {
    expect(getRef('REF00000000000000000000000000')).toBeNull();
  });

  it('lists refs with no filters', async () => {
    await createRef({ title: 'Ref A', content: 'A content' });
    await createRef({ title: 'Ref B', content: 'B content' });
    const refs = listRefs({});
    expect(refs).toHaveLength(2);
  });

  it('filters refs by tag', async () => {
    await createRef({ title: 'Tagged', content: 'X', tags: ['alpha'] });
    await createRef({ title: 'Untagged', content: 'Y' });
    const refs = listRefs({ tags: ['alpha'] });
    expect(refs).toHaveLength(1);
    expect(refs[0]?.title).toBe('Tagged');
  });

  it('filters refs by minimum confidence', async () => {
    await createRef({ title: 'Low', content: 'X', confidence: 'low' });
    await createRef({ title: 'High', content: 'Y', confidence: 'high' });
    const refs = listRefs({ confidenceMin: 'high' });
    expect(refs).toHaveLength(1);
    expect(refs[0]?.title).toBe('High');
  });

  it('respects limit', async () => {
    await createRef({ title: 'A', content: 'X' });
    await createRef({ title: 'B', content: 'Y' });
    await createRef({ title: 'C', content: 'Z' });
    const refs = listRefs({ limit: 2 });
    expect(refs).toHaveLength(2);
  });

  it('updates a ref', async () => {
    const created = await createRef({ title: 'Original', content: 'Old content' });
    const updated = await updateRef(created.id, {
      title: 'Updated',
      content: 'New content',
      confidence: 'very-high',
    });
    expect(updated?.title).toBe('Updated');
    expect(updated?.content).toBe('New content');
    expect(updated?.confidence).toBe('very-high');
  });

  it('updates ref tags (replaces all)', async () => {
    const created = await createRef({
      title: 'Tagged',
      content: 'X',
      tags: ['old-tag'],
    });
    const updated = await updateRef(created.id, { tags: ['new-tag-1', 'new-tag-2'] });
    expect(updated?.tags).toEqual(['new-tag-1', 'new-tag-2']);
  });

  it('returns null when updating nonexistent ref', async () => {
    expect(await updateRef('REF00000000000000000000000000', { title: 'X' })).toBeNull();
  });

  it('deletes a ref', async () => {
    const created = await createRef({ title: 'To Delete', content: 'Gone' });
    const deleted = deleteRef(created.id);
    expect(deleted).toBe(true);
    expect(getRef(created.id)).toBeNull();
  });

  it('returns false when deleting nonexistent ref', () => {
    expect(deleteRef('REF00000000000000000000000000')).toBe(false);
  });

  it('deletes associated tags when ref is deleted', async () => {
    const created = await createRef({
      title: 'Tagged Ref',
      content: 'X',
      tags: ['tag1', 'tag2'],
    });
    deleteRef(created.id);
    expect(getRef(created.id)).toBeNull();
    // Verify tags are actually gone from the table
    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const remainingTags = db
      .prepare('SELECT COUNT(*) as c FROM ref_tags WHERE ref_id = ?')
      .get(created.id) as { c: number };
    expect(remainingTags.c).toBe(0);
  });

  it('creates a ref with versions stored in ref_versions', async () => {
    const ref = await createRef({
      title: 'Versioned Ref',
      content: 'Applies to multiple AS versions.',
      version: ['9.5.0', '9.6.0', '9.6.4'],
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM ref_versions WHERE ref_id = ? ORDER BY version',
      )
      .all(ref.id) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.version)).toEqual(['9.5.0', '9.6.0', '9.6.4']);
    for (const row of rows) {
      expect(row.version_scheme).toBe('semver');
    }
  });

  it('creates a ref with single version string', async () => {
    const ref = await createRef({
      title: 'Single Version Ref',
      content: 'Only one version.',
      version: '2.0.0',
      versionScheme: 'string',
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM ref_versions WHERE ref_id = ?',
      )
      .all(ref.id) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe('2.0.0');
    expect(rows[0]!.version_scheme).toBe('string');
  });

  it('creates a ref without versions (no rows in ref_versions)', async () => {
    const ref = await createRef({
      title: 'Unversioned Ref',
      content: 'No version tags.',
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT COUNT(*) as c FROM ref_versions WHERE ref_id = ?',
      )
      .get(ref.id) as { c: number };

    expect(rows.c).toBe(0);
  });

  it('preserves existing fields when partially updating', async () => {
    const created = await createRef({
      title: 'Original Title',
      content: 'Original content',
      confidence: 'high',
      source: 'tested',
      tags: ['keep-this'],
    });
    const updated = await updateRef(created.id, { title: 'New Title' });
    expect(updated?.title).toBe('New Title');
    expect(updated?.content).toBe('Original content');
    expect(updated?.confidence).toBe('high');
    expect(updated?.source).toBe('tested');
    // Tags should be preserved when not provided in update
    expect(updated?.tags).toEqual(['keep-this']);
  });
});
