// src/core/admin/__tests__/versions.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../../ingest/pipeline.js';
import { createRef } from '../../entities/refs.js';
import { createExample } from '../../entities/examples.js';
import { listVersions, addVersion, removeVersion, setVersionScheme } from '../versions.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('admin version management', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-admin-ver-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Document version management ─────────────────────────────────

  it('listVersions returns versions for a document', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'test.md'), '# Test\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath: path.join(docsDir, 'test.md'),
      collectionName: 'test-col',
      docsDir,
      profile,
      version: ['1.0.0', '2.0.0'],
    });

    const versions = listVersions(result.documentId);
    expect(versions).toHaveLength(2);
    expect(versions.map((v) => v.version)).toEqual(['1.0.0', '2.0.0']);
    expect(versions[0]!.version_scheme).toBe('semver');
  }, 30_000);

  it('addVersion adds a version to a document', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'add.md'), '# Add\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath: path.join(docsDir, 'add.md'),
      collectionName: 'test-col',
      docsDir,
      profile,
    });

    // Initially no versions
    expect(listVersions(result.documentId)).toHaveLength(0);

    addVersion(result.documentId, '3.0.0');
    const versions = listVersions(result.documentId);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('3.0.0');
    expect(versions[0]!.version_scheme).toBe('semver');
  }, 30_000);

  it('removeVersion removes a version', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'rm.md'), '# Remove\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath: path.join(docsDir, 'rm.md'),
      collectionName: 'test-col',
      docsDir,
      profile,
      version: ['1.0.0', '2.0.0'],
    });

    removeVersion(result.documentId, '1.0.0');
    const versions = listVersions(result.documentId);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.version).toBe('2.0.0');
  }, 30_000);

  it('setVersionScheme bulk-updates scheme for a collection', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# A\nContent A.');
    fs.writeFileSync(path.join(docsDir, 'b.md'), '# B\nContent B.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const resultA = await ingestFile({
      filePath: path.join(docsDir, 'a.md'),
      collectionName: 'bulk-col',
      docsDir,
      profile,
      version: '1.0.0',
    });
    const resultB = await ingestFile({
      filePath: path.join(docsDir, 'b.md'),
      collectionName: 'bulk-col',
      docsDir,
      profile,
      version: '2.0.0',
    });

    // Both should be semver initially
    expect(listVersions(resultA.documentId)[0]!.version_scheme).toBe('semver');
    expect(listVersions(resultB.documentId)[0]!.version_scheme).toBe('semver');

    const result = setVersionScheme('bulk-col', 'calver');
    expect(result.updated).toBe(2);

    // Both should now be calver
    expect(listVersions(resultA.documentId)[0]!.version_scheme).toBe('calver');
    expect(listVersions(resultB.documentId)[0]!.version_scheme).toBe('calver');
  }, 30_000);

  it('ignores duplicate version add', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'dup.md'), '# Dup\nContent.');

    const profile = ProfileSchema.parse({ chunking: { strategy: 'single' } });
    const result = await ingestFile({
      filePath: path.join(docsDir, 'dup.md'),
      collectionName: 'test-col',
      docsDir,
      profile,
      version: '1.0.0',
    });

    // Add the same version again — should silently succeed
    addVersion(result.documentId, '1.0.0');
    const versions = listVersions(result.documentId);
    expect(versions).toHaveLength(1);
  }, 30_000);

  // ── REF entity version management ───────────────────────────────

  it('works with ref entities (auto-detects from REF prefix)', async () => {
    const ref = await createRef({
      title: 'Versioned Ref',
      content: 'Ref content for version testing.',
      version: '1.0.0',
    });

    // Verify initial version
    const initial = listVersions(ref.id);
    expect(initial).toHaveLength(1);
    expect(initial[0]!.version).toBe('1.0.0');

    // Add another version
    addVersion(ref.id, '2.0.0', 'string');
    const updated = listVersions(ref.id);
    expect(updated).toHaveLength(2);
    expect(updated.map((v) => v.version)).toEqual(['1.0.0', '2.0.0']);

    // Remove the first version
    removeVersion(ref.id, '1.0.0');
    const afterRemove = listVersions(ref.id);
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0]!.version).toBe('2.0.0');
  }, 30_000);

  // ── Example entity version management ───────────────────────────

  it('works with example entities (auto-detects from EXP prefix)', async () => {
    const example = await createExample({
      title: 'Versioned Example',
      content: 'console.log("hello");',
      version: ['3.0.0', '4.0.0'],
    });

    // Verify initial versions
    const initial = listVersions(example.id);
    expect(initial).toHaveLength(2);
    expect(initial.map((v) => v.version)).toEqual(['3.0.0', '4.0.0']);

    // Add a third version
    addVersion(example.id, '5.0.0');
    expect(listVersions(example.id)).toHaveLength(3);

    // Remove one
    removeVersion(example.id, '3.0.0');
    const afterRemove = listVersions(example.id);
    expect(afterRemove).toHaveLength(2);
    expect(afterRemove.map((v) => v.version)).toEqual(['4.0.0', '5.0.0']);
  }, 30_000);

  // ── Error cases ─────────────────────────────────────────────────

  it('throws for chunk IDs', () => {
    expect(() => listVersions('DOC01ABC.0')).toThrow(
      /chunks.*inherit versions/i,
    );
  });

  it('throws for unrecognized IDs', () => {
    expect(() => listVersions('UNKNOWN_123')).toThrow(
      /cannot detect entity type/i,
    );
  });
});
