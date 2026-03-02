import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getSchemaStatements, SCHEMA_VERSION } from './schema.js';
import { runMigrations } from './migrate.js';

let _db: Database.Database | null = null;

export interface CreateDatabaseOptions {
  dimensions: number;
}

/**
 * Create or open a ragref database. Initializes schema if new.
 */
export function createDatabase(
  dbPath: string,
  options: CreateDatabaseOptions,
): Database.Database {
  // Ensure parent directory exists
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath);

  // Load sqlite-vec extension
  sqliteVec.load(db);

  // Enable WAL mode and foreign keys
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Run any pending migrations on existing databases (v1→v2, etc.)
  // Must run BEFORE DDL so ALTER TABLE applies to old schema, and before
  // schema_version is bumped (which would cause the migration to skip).
  runMigrations(db);

  // Create schema (IF NOT EXISTS — safe for both fresh and migrated DBs)
  const statements = getSchemaStatements(options.dimensions);
  const transaction = db.transaction(() => {
    for (const sql of statements) {
      db.exec(sql);
    }

    // Set meta values (upsert)
    const upsertMeta = db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    upsertMeta.run('schema_version', String(SCHEMA_VERSION));
    upsertMeta.run('embedding_dimensions', String(options.dimensions));
  });
  transaction();

  _db = db;
  return db;
}

/**
 * Get the current database instance. Throws if not initialized.
 */
export function getDatabase(): Database.Database {
  if (_db === null) {
    throw new Error('Database not initialized. Call createDatabase() first.');
  }
  return _db;
}

/**
 * Close the current database connection.
 */
export function closeDatabase(): void {
  if (_db !== null) {
    _db.close();
    _db = null;
  }
}
