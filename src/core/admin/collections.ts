// src/core/admin/collections.ts
import { getDatabase } from '../db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ── Public interfaces ──────────────────────────────────────────────

export interface CollectionSummary {
  name: string;
  documentCount: number;
  chunkCount: number;
  profileName: string | null;
  profileHash: string | null;
  createdAt: string;
}

export interface CollectionInfo extends CollectionSummary {
  totalContentLength: number;
  formats: string[];
  versions: string[];
  tags: string[];
}

// ── Raw row types (from SQL) ───────────────────────────────────────

interface CollectionSummaryRow {
  name: string;
  document_count: number;
  chunk_count: number;
  profile_name: string | null;
  profile_hash: string | null;
  created_at: string;
}

interface CollectionInfoRow extends CollectionSummaryRow {
  total_content_length: number;
}

interface StringValueRow {
  value: string;
}

// ── CRUD operations ────────────────────────────────────────────────

/**
 * List all collections with document and chunk counts.
 * Returns an empty array when no collections exist.
 */
export function listCollections(): CollectionSummary[] {
  const db = getDatabase();

  const rows = db
    .prepare(
      `SELECT
        c.name,
        c.profile_name,
        c.profile_hash,
        c.created_at,
        COUNT(DISTINCT d.id) AS document_count,
        COUNT(DISTINCT ch.id) AS chunk_count
      FROM collections c
      LEFT JOIN documents d ON d.collection_name = c.name
      LEFT JOIN chunks ch ON ch.document_id = d.id
      GROUP BY c.name
      ORDER BY c.name`,
    )
    .all() as CollectionSummaryRow[];

  return rows.map((row) => ({
    name: row.name,
    documentCount: row.document_count,
    chunkCount: row.chunk_count,
    profileName: row.profile_name,
    profileHash: row.profile_hash,
    createdAt: row.created_at,
  }));
}

/**
 * Get detailed info for a single collection. Returns null if it doesn't exist.
 */
export function getCollectionInfo(name: string): CollectionInfo | null {
  const db = getDatabase();

  const row = db
    .prepare(
      `SELECT
        c.name,
        c.profile_name,
        c.profile_hash,
        c.created_at,
        COUNT(DISTINCT d.id) AS document_count,
        COUNT(DISTINCT ch.id) AS chunk_count,
        COALESCE(SUM(LENGTH(d.content)), 0) AS total_content_length
      FROM collections c
      LEFT JOIN documents d ON d.collection_name = c.name
      LEFT JOIN chunks ch ON ch.document_id = d.id
      WHERE c.name = ?
      GROUP BY c.name`,
    )
    .get(name) as CollectionInfoRow | undefined;

  if (row === undefined) {
    return null;
  }

  // Distinct formats from documents
  const formatRows = db
    .prepare(
      `SELECT DISTINCT format AS value
       FROM documents
       WHERE collection_name = ?
       ORDER BY format`,
    )
    .all(name) as StringValueRow[];

  // Distinct versions from document_versions
  const versionRows = db
    .prepare(
      `SELECT DISTINCT dv.version AS value
       FROM document_versions dv
       JOIN documents d ON d.id = dv.document_id
       WHERE d.collection_name = ?
       ORDER BY dv.version`,
    )
    .all(name) as StringValueRow[];

  // Distinct tags from document_tags
  const tagRows = db
    .prepare(
      `SELECT DISTINCT dt.tag AS value
       FROM document_tags dt
       JOIN documents d ON d.id = dt.document_id
       WHERE d.collection_name = ?
       ORDER BY dt.tag`,
    )
    .all(name) as StringValueRow[];

  return {
    name: row.name,
    documentCount: row.document_count,
    chunkCount: row.chunk_count,
    profileName: row.profile_name,
    profileHash: row.profile_hash,
    createdAt: row.created_at,
    totalContentLength: row.total_content_length,
    formats: formatRows.map((r) => r.value),
    versions: versionRows.map((r) => r.value),
    tags: tagRows.map((r) => r.value),
  };
}

// ── Profile drift detection ──────────────────────────────────────

export interface DriftResult {
  collectionName: string;
  drifted: boolean;
  storedHash: string | null;
  currentHash: string;
  storedProfileName: string | null;
}

interface CollectionProfileRow {
  profile_name: string | null;
  profile_hash: string | null;
}

/**
 * Detect whether a collection's stored profile hash differs from the
 * current profile hash.  Throws if the collection does not exist.
 */
export function detectProfileDrift(
  collectionName: string,
  currentProfileHash: string,
): DriftResult {
  const db = getDatabase();

  const row = db
    .prepare(
      `SELECT profile_name, profile_hash
       FROM collections
       WHERE name = ?`,
    )
    .get(collectionName) as CollectionProfileRow | undefined;

  if (row === undefined) {
    throw new Error(`Collection "${collectionName}" not found`);
  }

  return {
    collectionName,
    drifted: row.profile_hash !== currentProfileHash,
    storedHash: row.profile_hash,
    currentHash: currentProfileHash,
    storedProfileName: row.profile_name,
  };
}

// ── Prune ─────────────────────────────────────────────────────────

export interface PruneOptions {
  dryRun?: boolean;
}

export interface PruneResult {
  pruned: number;
  remaining: number;
  prunedPaths: string[];
}

interface DocPathRow {
  id: string;
  source_path: string;
}

/**
 * Remove documents whose source files no longer exist on disk.
 *
 * Resolves each document's `source_path` relative to `docsDir` and checks
 * whether the file still exists. Documents referencing missing files are
 * deleted (CASCADE handles chunks, tags, versions, embeddings).
 *
 * With `dryRun: true`, reports what would be pruned without deleting.
 */
export function pruneCollection(
  collectionName: string,
  docsDir: string,
  options?: PruneOptions,
): PruneResult {
  const db = getDatabase();
  const dryRun = options?.dryRun ?? false;

  // Get all documents in this collection
  const docs = db
    .prepare(
      `SELECT id, source_path FROM documents WHERE collection_name = ?`,
    )
    .all(collectionName) as DocPathRow[];

  // Identify documents whose source files are missing
  const missing: { id: string; sourcePath: string }[] = [];
  for (const doc of docs) {
    const resolved = path.resolve(docsDir, doc.source_path);
    if (!fs.existsSync(resolved)) {
      missing.push({ id: doc.id, sourcePath: doc.source_path });
    }
  }

  // Delete in a transaction (unless dry run)
  if (!dryRun && missing.length > 0) {
    const deleteDoc = db.prepare('DELETE FROM documents WHERE id = ?');
    const deleteTx = db.transaction(() => {
      for (const doc of missing) {
        deleteDoc.run(doc.id);
      }
    });
    deleteTx();
  }

  return {
    pruned: missing.length,
    remaining: docs.length - missing.length,
    prunedPaths: missing.map((d) => d.sourcePath),
  };
}
