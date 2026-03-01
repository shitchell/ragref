import type Database from 'better-sqlite3';
import { SCHEMA_VERSION } from './schema.js';

/**
 * Run any pending migrations. For v1, this is a no-op since we
 * create the schema fresh. Future versions will add migration logic.
 */
export function runMigrations(db: Database.Database): void {
  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get() as { value: string } | undefined;

  const currentVersion = row !== undefined ? Number(row.value) : 0;

  if (currentVersion >= SCHEMA_VERSION) return;

  // Future migrations go here:
  // if (currentVersion < 2) { ... }

  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(String(SCHEMA_VERSION));
}
