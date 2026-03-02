// src/core/admin/versions.ts
import { getDatabase } from '../db/connection.js';
import { detectEntityType } from '../../types/ids.js';

// ── Public interfaces ──────────────────────────────────────────────

export interface VersionRow {
  version: string;
  version_scheme: string;
}

export interface SetSchemeResult {
  updated: number;
}

// ── Internal helpers ───────────────────────────────────────────────

function resolveVersionTable(entityId: string): { table: string; idCol: string } {
  const entityType = detectEntityType(entityId);
  switch (entityType) {
    case 'doc':
      return { table: 'document_versions', idCol: 'document_id' };
    case 'ref':
      return { table: 'ref_versions', idCol: 'ref_id' };
    case 'example':
      return { table: 'example_versions', idCol: 'example_id' };
    case 'chunk':
      throw new Error(
        `Cannot manage versions for chunks — they inherit versions from their parent document (ID: ${entityId})`,
      );
    default:
      throw new Error(
        `Cannot detect entity type from ID "${entityId}". Expected DOC_*, REF_*, or EXP_* prefix.`,
      );
  }
}

// ── CRUD operations ────────────────────────────────────────────────

/**
 * List all versions for an entity. Auto-detects entity type from ID prefix.
 */
export function listVersions(entityId: string): VersionRow[] {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);

  const rows = db
    .prepare(`SELECT version, version_scheme FROM ${table} WHERE ${idCol} = ? ORDER BY version`)
    .all(entityId) as VersionRow[];

  return rows;
}

/**
 * Add a version to an entity. Silently ignores duplicates (INSERT OR IGNORE).
 * Auto-detects entity type from ID prefix.
 */
export function addVersion(
  entityId: string,
  version: string,
  scheme?: string,
): void {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);
  const versionScheme = scheme ?? 'semver';

  db.prepare(
    `INSERT OR IGNORE INTO ${table} (${idCol}, version, version_scheme) VALUES (?, ?, ?)`,
  ).run(entityId, version, versionScheme);
}

/**
 * Remove a version from an entity. Auto-detects entity type from ID prefix.
 */
export function removeVersion(entityId: string, version: string): void {
  const db = getDatabase();
  const { table, idCol } = resolveVersionTable(entityId);

  db.prepare(
    `DELETE FROM ${table} WHERE ${idCol} = ? AND version = ?`,
  ).run(entityId, version);
}

/**
 * Bulk-update the version_scheme for all document versions in a collection.
 * Only applies to document_versions (collections are a document concept).
 */
export function setVersionScheme(
  collectionName: string,
  scheme: string,
): SetSchemeResult {
  const db = getDatabase();

  const result = db.prepare(
    `UPDATE document_versions SET version_scheme = ?
     WHERE document_id IN (
       SELECT id FROM documents WHERE collection_name = ?
     )`,
  ).run(scheme, collectionName);

  return { updated: result.changes };
}
