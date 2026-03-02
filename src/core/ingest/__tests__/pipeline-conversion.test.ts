// src/core/ingest/__tests__/pipeline-conversion.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestFile } from '../pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('ingest pipeline conversion options', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-conv-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });
  });

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes outputFormat from profile.conversion to converter', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'test.html');
    fs.writeFileSync(
      filePath,
      `<html><body><p>This is <strong>bold</strong> text.</p></body></html>`,
    );

    // Ingest with plain output format
    const plainProfile = ProfileSchema.parse({
      conversion: { output_format: 'plain' },
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-conv',
      docsDir,
      profile: plainProfile,
    });

    const db = getDatabase();
    const chunk = db.prepare(
      'SELECT content FROM chunks WHERE document_id = ?',
    ).get(result.documentId) as { content: string } | undefined;

    // Plain format should NOT contain markdown bold markers
    expect(chunk).toBeDefined();
    expect(chunk!.content).not.toContain('**');
    expect(chunk!.content).toContain('bold');
  }, 30_000);

  it('preserves markdown formatting when output_format is markdown', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'test.html');
    fs.writeFileSync(
      filePath,
      `<html><body><p>This is <strong>bold</strong> text.</p></body></html>`,
    );

    // Ingest with markdown output format
    const mdProfile = ProfileSchema.parse({
      conversion: { output_format: 'markdown' },
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-conv-md',
      docsDir,
      profile: mdProfile,
    });

    const db = getDatabase();
    const chunk = db.prepare(
      'SELECT content FROM chunks WHERE document_id = ?',
    ).get(result.documentId) as { content: string } | undefined;

    // Markdown format SHOULD contain markdown bold markers
    expect(chunk).toBeDefined();
    expect(chunk!.content).toContain('**bold**');
  }, 30_000);

  it('stores multiple versions when version is an array', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'multi-ver.md');
    fs.writeFileSync(filePath, '# Multi-version doc\nSome content.');

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-multi-ver',
      docsDir,
      profile,
      version: ['9.5.0', '9.6.0', '9.6.4'],
    });

    expect(result.skipped).toBe(false);

    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM document_versions WHERE document_id = ? ORDER BY version',
      )
      .all(result.documentId) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.version)).toEqual(['9.5.0', '9.6.0', '9.6.4']);
    // Default scheme is semver
    for (const row of rows) {
      expect(row.version_scheme).toBe('semver');
    }
  }, 30_000);

  it('stores version with custom scheme', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'prefix-ver.md');
    fs.writeFileSync(filePath, '# Prefix version doc\nContent here.');

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-prefix-ver',
      docsDir,
      profile,
      version: '2026-Q1',
      versionScheme: 'string',
    });

    expect(result.skipped).toBe(false);

    const db = getDatabase();
    const row = db
      .prepare(
        'SELECT version, version_scheme FROM document_versions WHERE document_id = ?',
      )
      .get(result.documentId) as { version: string; version_scheme: string } | undefined;

    expect(row).toBeDefined();
    expect(row!.version).toBe('2026-Q1');
    expect(row!.version_scheme).toBe('string');
  }, 30_000);

  it('stores single string version as one row', async () => {
    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    const filePath = path.join(docsDir, 'single-ver.md');
    fs.writeFileSync(filePath, '# Single version\nContent.');

    const profile = ProfileSchema.parse({
      chunking: { strategy: 'single' },
    });
    const result = await ingestFile({
      filePath,
      collectionName: 'test-single-ver',
      docsDir,
      profile,
      version: '1.0.0',
    });

    const db = getDatabase();
    const rows = db
      .prepare(
        'SELECT version, version_scheme FROM document_versions WHERE document_id = ?',
      )
      .all(result.documentId) as Array<{ version: string; version_scheme: string }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe('1.0.0');
    expect(rows[0]!.version_scheme).toBe('semver');
  }, 30_000);
});
