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
});
