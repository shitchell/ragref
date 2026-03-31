import type Database from 'better-sqlite3';
import { SCHEMA_VERSION } from './schema.js';

/**
 * Run any pending migrations on an existing database.
 * For a fresh database (no meta table), returns immediately — the
 * DDL in connection.ts will create the full current schema.
 */
export function runMigrations(db: Database.Database): void {
  // Check if meta table exists — if not, this is a fresh DB; skip.
  const metaExists = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'",
    )
    .get() as { 1: number } | undefined;
  if (metaExists === undefined) return;

  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get() as { value: string } | undefined;

  const currentVersion = row !== undefined ? Number(row.value) : 0;

  if (currentVersion >= SCHEMA_VERSION) return;

  if (currentVersion < 2) {
    // ALTER TABLE does not support IF NOT EXISTS — guard with PRAGMA table_info
    // to make this step idempotent (handles interrupted prior migrations).
    const cols = db
      .prepare('PRAGMA table_info(document_versions)')
      .all() as Array<{ name: string }>;
    const hasVersionScheme = cols.some((c) => c.name === 'version_scheme');
    if (!hasVersionScheme) {
      db.exec(
        `ALTER TABLE document_versions ADD COLUMN version_scheme TEXT NOT NULL DEFAULT 'semver'`,
      );
    }
    db.exec(`CREATE TABLE IF NOT EXISTS ref_versions (
      ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (ref_id, version)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS example_versions (
      example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (example_id, version)
    )`);
  }

  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(String(SCHEMA_VERSION));
}
