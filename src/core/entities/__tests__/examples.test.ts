// src/core/entities/__tests__/examples.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createExample, getExample, listExamples, updateExample, deleteExample } from '../examples.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('EXP entity CRUD', () => {
  let dbPath: string;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-exps-'));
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

  it('creates an example with required fields', async () => {
    const example = await createExample({
      title: 'Login Helper',
      content: 'await page.fill("#username", user);',
    });
    expect(example.id).toMatch(/^EXP[0-9A-Z]{26}$/);
    expect(example.title).toBe('Login Helper');
    expect(example.language).toBe('typescript');
    expect(example.context).toBeNull();
  });

  it('creates an example with all optional fields', async () => {
    const example = await createExample({
      title: 'SQL Insert Pattern',
      content: 'INSERT INTO foo VALUES (?)',
      language: 'sql',
      context: 'Use for parameterized queries to prevent injection.',
      tags: ['database', 'sql', 'security'],
    });
    expect(example.language).toBe('sql');
    expect(example.context).toBe('Use for parameterized queries to prevent injection.');
    expect(example.tags).toEqual(['database', 'security', 'sql']); // alphabetical from DB
  });

  it('retrieves an example by ID', async () => {
    const created = await createExample({
      title: 'Test Example',
      content: 'const x = 1;',
    });
    const fetched = getExample(created.id);
    expect(fetched).not.toBeNull();
    expect(fetched?.title).toBe('Test Example');
  });

  it('returns null for nonexistent example', () => {
    expect(getExample('EXP00000000000000000000000000')).toBeNull();
  });

  it('lists examples with no filters', async () => {
    await createExample({ title: 'A', content: 'x' });
    await createExample({ title: 'B', content: 'y' });
    const examples = listExamples({});
    expect(examples).toHaveLength(2);
  });

  it('filters examples by tag', async () => {
    await createExample({ title: 'Tagged', content: 'x', tags: ['alpha'] });
    await createExample({ title: 'Untagged', content: 'y' });
    const examples = listExamples({ tags: ['alpha'] });
    expect(examples).toHaveLength(1);
    expect(examples[0]?.title).toBe('Tagged');
  });

  it('filters examples by language', async () => {
    await createExample({ title: 'TS', content: 'x', language: 'typescript' });
    await createExample({ title: 'PY', content: 'y', language: 'python' });
    const examples = listExamples({ language: 'python' });
    expect(examples).toHaveLength(1);
    expect(examples[0]?.title).toBe('PY');
  });

  it('respects limit', async () => {
    await createExample({ title: 'A', content: 'x' });
    await createExample({ title: 'B', content: 'y' });
    await createExample({ title: 'C', content: 'z' });
    const examples = listExamples({ limit: 2 });
    expect(examples).toHaveLength(2);
  });

  it('updates an example', async () => {
    const created = await createExample({ title: 'Original', content: 'old' });
    const updated = await updateExample(created.id, {
      title: 'Updated',
      content: 'new',
      language: 'python',
    });
    expect(updated?.title).toBe('Updated');
    expect(updated?.content).toBe('new');
    expect(updated?.language).toBe('python');
  });

  it('updates example tags (replaces all)', async () => {
    const created = await createExample({
      title: 'Tagged',
      content: 'x',
      tags: ['old-tag'],
    });
    const updated = await updateExample(created.id, { tags: ['new-tag'] });
    expect(updated?.tags).toEqual(['new-tag']);
  });

  it('returns null when updating nonexistent example', async () => {
    expect(await updateExample('EXP00000000000000000000000000', { title: 'X' })).toBeNull();
  });

  it('deletes an example', async () => {
    const created = await createExample({ title: 'To Delete', content: 'gone' });
    const deleted = deleteExample(created.id);
    expect(deleted).toBe(true);
    expect(getExample(created.id)).toBeNull();
  });

  it('returns false when deleting nonexistent example', () => {
    expect(deleteExample('EXP00000000000000000000000000')).toBe(false);
  });

  it('deletes associated tags when example is deleted', async () => {
    const created = await createExample({
      title: 'Tagged Example',
      content: 'x',
      tags: ['tag1', 'tag2'],
    });
    deleteExample(created.id);
    expect(getExample(created.id)).toBeNull();
    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const remainingTags = db.prepare('SELECT COUNT(*) as c FROM example_tags WHERE example_id = ?').get(created.id) as { c: number };
    expect(remainingTags.c).toBe(0);
  });

  it('creates an example with versions stored in example_versions', async () => {
    const example = await createExample({
      title: 'Versioned Example',
      content: 'await page.click("button");',
      version: ['9.5.0', '9.6.0', '9.6.4'],
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM example_versions WHERE example_id = ? ORDER BY version',
      )
      .all(example.id) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.version)).toEqual(['9.5.0', '9.6.0', '9.6.4']);
    for (const row of rows) {
      expect(row.version_scheme).toBe('semver');
    }
  });

  it('creates an example with single version and custom scheme', async () => {
    const example = await createExample({
      title: 'Prefix Version Example',
      content: 'some code',
      version: 'v3',
      versionScheme: 'prefix',
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM example_versions WHERE example_id = ?',
      )
      .all(example.id) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe('v3');
    expect(rows[0]!.version_scheme).toBe('prefix');
  });

  it('creates an example without versions (no rows in example_versions)', async () => {
    const example = await createExample({
      title: 'Unversioned Example',
      content: 'code snippet',
    });

    const { getDatabase } = await import('../../db/connection.js');
    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT COUNT(*) as c FROM example_versions WHERE example_id = ?',
      )
      .get(example.id) as { c: number };

    expect(rows.c).toBe(0);
  });

  it('preserves existing fields when partially updating', async () => {
    const created = await createExample({
      title: 'Original Title',
      content: 'Original content',
      language: 'python',
      context: 'Some context',
      tags: ['keep-me'],
    });
    const updated = await updateExample(created.id, { title: 'New Title' });
    expect(updated?.title).toBe('New Title');
    expect(updated?.content).toBe('Original content');
    expect(updated?.language).toBe('python');
    expect(updated?.context).toBe('Some context');
    expect(updated?.tags).toEqual(['keep-me']);
  });
});
