// src/core/db/__tests__/connection.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import { createDatabase, closeDatabase } from '../connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('createDatabase', () => {
  let dbPath: string;

  afterEach(() => {
    if (dbPath) {
      closeDatabase();
      for (const suffix of ['', '-wal', '-shm']) {
        const p = dbPath + suffix;
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  });

  it('creates a new database with all tables', () => {
    dbPath = path.join(os.tmpdir(), `ragref-test-${Date.now()}.db`);
    const db = createDatabase(dbPath, { dimensions: 384 });

    // Check tables exist
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain('collections');
    expect(tableNames).toContain('documents');
    expect(tableNames).toContain('document_tags');
    expect(tableNames).toContain('document_versions');
    expect(tableNames).toContain('chunks');
    expect(tableNames).toContain('refs');
    expect(tableNames).toContain('ref_tags');
    expect(tableNames).toContain('examples');
    expect(tableNames).toContain('example_tags');
    expect(tableNames).toContain('edges');
    expect(tableNames).toContain('resource_anchors');
    expect(tableNames).toContain('meta');
  });

  it('stores schema version in meta table', () => {
    dbPath = path.join(os.tmpdir(), `ragref-test-${Date.now()}.db`);
    const db = createDatabase(dbPath, { dimensions: 384 });

    const row = db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    expect(row).toBeDefined();
    expect(Number(row?.value)).toBeGreaterThan(0);
  });

  it('stores embedding dimensions in meta table', () => {
    dbPath = path.join(os.tmpdir(), `ragref-test-${Date.now()}.db`);
    const db = createDatabase(dbPath, { dimensions: 384 });

    const row = db
      .prepare("SELECT value FROM meta WHERE key = 'embedding_dimensions'")
      .get() as { value: string } | undefined;
    expect(row?.value).toBe('384');
  });

  it('enables WAL mode', () => {
    dbPath = path.join(os.tmpdir(), `ragref-test-${Date.now()}.db`);
    const db = createDatabase(dbPath, { dimensions: 384 });

    const row = db.prepare('PRAGMA journal_mode').get() as {
      journal_mode: string;
    };
    expect(row.journal_mode).toBe('wal');
  });
});
