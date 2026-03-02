// src/core/db/__tests__/migration.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { SCHEMA_VERSION, getSchemaStatements } from '../schema.js';
import { runMigrations } from '../migrate.js';
import { createDatabase, closeDatabase } from '../connection.js';

/** Helper: clean up a database file and its WAL/SHM siblings */
function cleanupDb(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = dbPath + suffix;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

describe('Schema v2 migration', () => {
  const dbPaths: string[] = [];

  function tmpDb(): string {
    const p = path.join(os.tmpdir(), `ragref-migration-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    dbPaths.push(p);
    return p;
  }

  afterEach(() => {
    closeDatabase();
    for (const p of dbPaths) {
      cleanupDb(p);
    }
    dbPaths.length = 0;
  });

  // ── Schema version constant ────────────────────────────────────────

  it('SCHEMA_VERSION is 2', () => {
    expect(SCHEMA_VERSION).toBe(2);
  });

  // ── Fresh schema checks ────────────────────────────────────────────

  describe('fresh schema (via createDatabase)', () => {
    it('document_versions has version_scheme column', () => {
      const dbPath = tmpDb();
      const db = createDatabase(dbPath, { dimensions: 384 });

      const cols = db
        .prepare("PRAGMA table_info('document_versions')")
        .all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
      const vsCol = cols.find((c) => c.name === 'version_scheme');

      expect(vsCol).toBeDefined();
      expect(vsCol!.type).toBe('TEXT');
      expect(vsCol!.notnull).toBe(1);
      expect(vsCol!.dflt_value).toBe("'semver'");
    });

    it('ref_versions table exists with correct columns', () => {
      const dbPath = tmpDb();
      const db = createDatabase(dbPath, { dimensions: 384 });

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ref_versions'")
        .all() as Array<{ name: string }>;
      expect(tables).toHaveLength(1);

      const cols = db
        .prepare("PRAGMA table_info('ref_versions')")
        .all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      expect(colNames).toContain('ref_id');
      expect(colNames).toContain('version');
      expect(colNames).toContain('version_scheme');
    });

    it('example_versions table exists with correct columns', () => {
      const dbPath = tmpDb();
      const db = createDatabase(dbPath, { dimensions: 384 });

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='example_versions'")
        .all() as Array<{ name: string }>;
      expect(tables).toHaveLength(1);

      const cols = db
        .prepare("PRAGMA table_info('example_versions')")
        .all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      expect(colNames).toContain('example_id');
      expect(colNames).toContain('version');
      expect(colNames).toContain('version_scheme');
    });
  });

  // ── v1 → v2 migration ──────────────────────────────────────────────

  describe('v1 → v2 migration', () => {
    /**
     * Build a v1-schema database from scratch (the old DDL without
     * version_scheme / ref_versions / example_versions).
     */
    function createV1Database(dbPath: string): Database.Database {
      const db = new Database(dbPath);
      sqliteVec.load(db);
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');

      // Execute the v1 DDL — we inline it here to guarantee a true v1 DB.
      const v1Statements: string[] = [
        `CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS collections (
          name TEXT PRIMARY KEY,
          description TEXT,
          profile_name TEXT,
          profile_hash TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS documents (
          id TEXT PRIMARY KEY,
          collection_name TEXT NOT NULL REFERENCES collections(name),
          title TEXT NOT NULL,
          source_path TEXT NOT NULL,
          content TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          format TEXT NOT NULL,
          metadata TEXT DEFAULT '{}',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS document_tags (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          PRIMARY KEY (document_id, tag)
        )`,
        // v1 document_versions — NO version_scheme column
        `CREATE TABLE IF NOT EXISTS document_versions (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          version TEXT NOT NULL,
          PRIMARY KEY (document_id, version)
        )`,
        `CREATE TABLE IF NOT EXISTS chunks (
          id TEXT PRIMARY KEY,
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          title TEXT,
          content TEXT NOT NULL,
          breadcrumb TEXT,
          start_line INTEGER,
          end_line INTEGER,
          token_count INTEGER,
          sections TEXT DEFAULT '[]',
          summary TEXT,
          summary_model TEXT,
          summary_prompt_hash TEXT,
          strategy TEXT NOT NULL,
          UNIQUE(document_id, chunk_index)
        )`,
        `CREATE TABLE IF NOT EXISTS refs (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          confidence TEXT NOT NULL DEFAULT 'medium',
          source TEXT NOT NULL DEFAULT 'inferred',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS ref_tags (
          ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          PRIMARY KEY (ref_id, tag)
        )`,
        `CREATE TABLE IF NOT EXISTS examples (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          language TEXT NOT NULL DEFAULT 'typescript',
          context TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS example_tags (
          example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          PRIMARY KEY (example_id, tag)
        )`,
        `CREATE TABLE IF NOT EXISTS edges (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_id TEXT NOT NULL,
          from_type TEXT NOT NULL,
          to_id TEXT NOT NULL,
          to_type TEXT NOT NULL,
          relation TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(from_id, from_type, to_id, to_type, relation)
        )`,
        `CREATE TABLE IF NOT EXISTS resource_anchors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_id TEXT NOT NULL,
          from_type TEXT NOT NULL,
          edge_id INTEGER REFERENCES edges(id) ON DELETE SET NULL,
          to_path TEXT NOT NULL,
          to_fragment TEXT,
          link_text TEXT,
          UNIQUE(from_id, to_path, to_fragment)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents(collection_name)`,
        `CREATE INDEX IF NOT EXISTS idx_documents_content_hash ON documents(content_hash)`,
        `CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id)`,
        `CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id, from_type)`,
        `CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id, to_type)`,
        `CREATE INDEX IF NOT EXISTS idx_anchors_edge ON resource_anchors(edge_id)`,
        `CREATE VIRTUAL TABLE IF NOT EXISTS document_embeddings USING vec0(
          document_id TEXT PRIMARY KEY,
          embedding FLOAT[384]
        )`,
        `CREATE VIRTUAL TABLE IF NOT EXISTS chunk_embeddings USING vec0(
          chunk_id TEXT PRIMARY KEY,
          embedding FLOAT[384]
        )`,
        `CREATE VIRTUAL TABLE IF NOT EXISTS ref_embeddings USING vec0(
          ref_id TEXT PRIMARY KEY,
          embedding FLOAT[384]
        )`,
        `CREATE VIRTUAL TABLE IF NOT EXISTS example_embeddings USING vec0(
          example_id TEXT PRIMARY KEY,
          embedding FLOAT[384]
        )`,
      ];

      const txn = db.transaction(() => {
        for (const sql of v1Statements) {
          db.exec(sql);
        }
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('schema_version', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run();
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('embedding_dimensions', '384') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run();
      });
      txn();

      return db;
    }

    it('adds version_scheme column to document_versions', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      // Verify v1 has no version_scheme column
      const colsBefore = db
        .prepare("PRAGMA table_info('document_versions')")
        .all() as Array<{ name: string }>;
      expect(colsBefore.map((c) => c.name)).not.toContain('version_scheme');

      // Run migration
      runMigrations(db);

      // Verify version_scheme now exists
      const colsAfter = db
        .prepare("PRAGMA table_info('document_versions')")
        .all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
      const vsCol = colsAfter.find((c) => c.name === 'version_scheme');
      expect(vsCol).toBeDefined();
      expect(vsCol!.type).toBe('TEXT');
      expect(vsCol!.notnull).toBe(1);
      expect(vsCol!.dflt_value).toBe("'semver'");

      db.close();
    });

    it('creates ref_versions table', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      runMigrations(db);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ref_versions'")
        .all() as Array<{ name: string }>;
      expect(tables).toHaveLength(1);

      const cols = db
        .prepare("PRAGMA table_info('ref_versions')")
        .all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      expect(colNames).toContain('ref_id');
      expect(colNames).toContain('version');
      expect(colNames).toContain('version_scheme');

      db.close();
    });

    it('creates example_versions table', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      runMigrations(db);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='example_versions'")
        .all() as Array<{ name: string }>;
      expect(tables).toHaveLength(1);

      const cols = db
        .prepare("PRAGMA table_info('example_versions')")
        .all() as Array<{ name: string }>;
      const colNames = cols.map((c) => c.name);
      expect(colNames).toContain('example_id');
      expect(colNames).toContain('version');
      expect(colNames).toContain('version_scheme');

      db.close();
    });

    it('updates schema_version to 2', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      runMigrations(db);

      const row = db
        .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(Number(row.value)).toBe(2);

      db.close();
    });

    it('preserves existing document_versions data with scheme defaulting to semver', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      // Insert prerequisite data for foreign keys
      db.prepare(
        "INSERT INTO collections (name, description) VALUES ('test-col', 'test')",
      ).run();
      db.prepare(
        "INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format) VALUES ('doc-1', 'test-col', 'Test Doc', '/test', 'content', 'hash1', 'text')",
      ).run();
      db.prepare(
        "INSERT INTO document_versions (document_id, version) VALUES ('doc-1', '1.0.0')",
      ).run();

      // Run migration
      runMigrations(db);

      // Verify data preserved with default scheme
      const row = db
        .prepare('SELECT * FROM document_versions WHERE document_id = ? AND version = ?')
        .get('doc-1', '1.0.0') as { document_id: string; version: string; version_scheme: string };
      expect(row).toBeDefined();
      expect(row.document_id).toBe('doc-1');
      expect(row.version).toBe('1.0.0');
      expect(row.version_scheme).toBe('semver');

      db.close();
    });

    it('is idempotent — running migration twice does not fail', () => {
      const dbPath = tmpDb();
      const db = createV1Database(dbPath);

      runMigrations(db);
      // Second call should be a no-op (version already at 2)
      expect(() => runMigrations(db)).not.toThrow();

      db.close();
    });
  });

  // ── connection.ts integration ───────────────────────────────────────

  describe('createDatabase runs migrations', () => {
    it('migrates v1 database when opened via createDatabase', () => {
      const dbPath = tmpDb();

      // First, create a raw v1 database manually
      const rawDb = new Database(dbPath);
      sqliteVec.load(rawDb);
      rawDb.pragma('journal_mode = WAL');
      rawDb.pragma('foreign_keys = ON');

      // Minimal v1 schema — just enough for migration to work
      rawDb.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS collections (
        name TEXT PRIMARY KEY, description TEXT, profile_name TEXT, profile_hash TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY, collection_name TEXT NOT NULL REFERENCES collections(name),
        title TEXT NOT NULL, source_path TEXT NOT NULL, content TEXT NOT NULL,
        content_hash TEXT NOT NULL, format TEXT NOT NULL, metadata TEXT DEFAULT '{}',
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS document_tags (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        tag TEXT NOT NULL, PRIMARY KEY (document_id, tag)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS document_versions (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version TEXT NOT NULL, PRIMARY KEY (document_id, version)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL, title TEXT, content TEXT NOT NULL, breadcrumb TEXT,
        start_line INTEGER, end_line INTEGER, token_count INTEGER, sections TEXT DEFAULT '[]',
        summary TEXT, summary_model TEXT, summary_prompt_hash TEXT, strategy TEXT NOT NULL,
        UNIQUE(document_id, chunk_index)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS refs (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL,
        confidence TEXT NOT NULL DEFAULT 'medium', source TEXT NOT NULL DEFAULT 'inferred',
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS ref_tags (
        ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
        tag TEXT NOT NULL, PRIMARY KEY (ref_id, tag)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS examples (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'typescript', context TEXT,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS example_tags (
        example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
        tag TEXT NOT NULL, PRIMARY KEY (example_id, tag)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, from_type TEXT NOT NULL,
        to_id TEXT NOT NULL, to_type TEXT NOT NULL, relation TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE(from_id, from_type, to_id, to_type, relation)
      )`);
      rawDb.exec(`CREATE TABLE IF NOT EXISTS resource_anchors (
        id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, from_type TEXT NOT NULL,
        edge_id INTEGER REFERENCES edges(id) ON DELETE SET NULL, to_path TEXT NOT NULL,
        to_fragment TEXT, link_text TEXT, UNIQUE(from_id, to_path, to_fragment)
      )`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents(collection_name)`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_documents_content_hash ON documents(content_hash)`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id)`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id, from_type)`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id, to_type)`);
      rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_anchors_edge ON resource_anchors(edge_id)`);
      rawDb.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS document_embeddings USING vec0(
        document_id TEXT PRIMARY KEY, embedding FLOAT[384]
      )`);
      rawDb.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chunk_embeddings USING vec0(
        chunk_id TEXT PRIMARY KEY, embedding FLOAT[384]
      )`);
      rawDb.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ref_embeddings USING vec0(
        ref_id TEXT PRIMARY KEY, embedding FLOAT[384]
      )`);
      rawDb.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS example_embeddings USING vec0(
        example_id TEXT PRIMARY KEY, embedding FLOAT[384]
      )`);

      // Insert v1 data
      rawDb.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '1')").run();
      rawDb.prepare("INSERT INTO meta (key, value) VALUES ('embedding_dimensions', '384')").run();
      rawDb.prepare("INSERT INTO collections (name) VALUES ('col1')").run();
      rawDb.prepare(
        "INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format) VALUES ('d1', 'col1', 'T', '/p', 'c', 'h', 'text')",
      ).run();
      rawDb.prepare("INSERT INTO document_versions (document_id, version) VALUES ('d1', '2.0.0')").run();
      rawDb.close();

      // Now open via createDatabase — should trigger migration
      const db = createDatabase(dbPath, { dimensions: 384 });

      // Verify migration ran
      const row = db
        .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(Number(row.value)).toBe(2);

      // Verify ref_versions exists
      const refVersionsTables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ref_versions'")
        .all();
      expect(refVersionsTables).toHaveLength(1);

      // Verify existing data preserved
      const versionRow = db
        .prepare('SELECT * FROM document_versions WHERE document_id = ?')
        .get('d1') as { document_id: string; version: string; version_scheme: string };
      expect(versionRow.version).toBe('2.0.0');
      expect(versionRow.version_scheme).toBe('semver');
    });
  });
});
