// src/core/ingest/links.ts
import { getDatabase } from '../db/connection.js';
import type { EntityType } from '../../types/enums.js';
import type { ExtractedLink } from '../../providers/converters/interface.js';

export type { ExtractedLink };

export interface StoreLinksOptions {
  entityId: string;
  entityType: EntityType;
  collectionName: string;
  links: ExtractedLink[];
}

/**
 * Store extracted links as resource_anchors rows in the DB.
 * Each link becomes a row with from_id, from_type, to_path, to_fragment, link_text.
 * Does NOT create edges yet — that's resolveAnchors' job.
 */
export function extractAndStoreLinks(options: StoreLinksOptions): void {
  const db = getDatabase();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO resource_anchors (from_id, from_type, to_path, to_fragment, link_text)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const link of options.links) {
    // Normalize null fragments to empty string so UNIQUE(from_id, to_path, to_fragment) works
    // (SQLite treats NULL != NULL for UNIQUE constraint purposes)
    insert.run(
      options.entityId,
      options.entityType,
      link.path,
      link.fragment ?? '',
      link.text,
    );
  }
}

/**
 * Resolve unlinked anchors to edges within a collection.
 *
 * For each anchor with edge_id = NULL, look for a document whose source_path
 * matches the anchor's to_path (normalized: strip leading ./) within the given
 * collection. If found, create an edge (from_id -> target doc, relation = 'references')
 * and update the anchor's edge_id.
 *
 * Returns the number of anchors newly resolved.
 */
export function resolveAnchors(collectionName: string): number {
  const db = getDatabase();

  const unresolved = db
    .prepare('SELECT * FROM resource_anchors WHERE edge_id IS NULL')
    .all() as Array<Record<string, unknown>>;

  let resolvedCount = 0;

  for (const anchor of unresolved) {
    const toPath = anchor['to_path'] as string;
    const fromId = anchor['from_id'] as string;
    const fromType = anchor['from_type'] as string;
    const anchorId = anchor['id'] as number;

    // Normalize: strip leading ./
    const normalizedPath = toPath.replace(/^\.\//, '');

    // Look for a document in this collection whose source_path matches
    const targetDoc = db
      .prepare(
        `SELECT id FROM documents
         WHERE collection_name = ?
           AND (source_path = ? OR source_path LIKE ?)`,
      )
      .get(collectionName, normalizedPath, `%/${normalizedPath}`) as
      | { id: string }
      | undefined;

    if (targetDoc === undefined) continue;

    // Create edge (INSERT OR IGNORE handles duplicate edges)
    const edgeResult = db
      .prepare(
        `INSERT OR IGNORE INTO edges (from_id, from_type, to_id, to_type, relation)
         VALUES (?, ?, ?, ?, 'references')`,
      )
      .run(fromId, fromType, targetDoc.id, 'doc');

    let edgeId: number;
    if (edgeResult.changes > 0) {
      edgeId = Number(edgeResult.lastInsertRowid);
    } else {
      // Edge already existed — look it up
      const existingEdge = db
        .prepare(
          `SELECT id FROM edges
           WHERE from_id = ? AND from_type = ? AND to_id = ? AND to_type = ? AND relation = 'references'`,
        )
        .get(fromId, fromType, targetDoc.id, 'doc') as { id: number };
      edgeId = existingEdge.id;
    }

    db.prepare('UPDATE resource_anchors SET edge_id = ? WHERE id = ?').run(
      edgeId,
      anchorId,
    );
    resolvedCount++;
  }

  return resolvedCount;
}
