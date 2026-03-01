// src/core/graph/edges.ts
import { getDatabase } from '../db/connection.js';
import { EntityTypeSchema, RelationTypeSchema } from '../../types/enums.js';
import type { EntityType, RelationType } from '../../types/enums.js';

// ── Public interfaces ──────────────────────────────────────────────

export interface CreateEdgeOptions {
  fromId: string;
  fromType: EntityType;
  toId: string;
  toType: EntityType;
  relation: RelationType;
}

export interface EdgeEntity {
  id: number;
  fromId: string;
  fromType: EntityType;
  toId: string;
  toType: EntityType;
  relation: RelationType;
  createdAt: string;
}

export interface RelatedEntity {
  entityId: string;
  entityType: EntityType;
  relation: RelationType;
  direction: 'outgoing' | 'incoming';
  edgeId: number;
}

// ── Internal helpers ───────────────────────────────────────────────

function rowToEdge(row: Record<string, unknown>): EdgeEntity {
  return {
    id: row['id'] as number,
    fromId: row['from_id'] as string,
    fromType: EntityTypeSchema.parse(row['from_type']),
    toId: row['to_id'] as string,
    toType: EntityTypeSchema.parse(row['to_type']),
    relation: RelationTypeSchema.parse(row['relation']),
    createdAt: row['created_at'] as string,
  };
}

// ── CRUD operations ────────────────────────────────────────────────

/**
 * Create an edge between two entities. Idempotent -- returns the existing
 * edge if an identical (from_id, from_type, to_id, to_type, relation) row
 * already exists, matching the UNIQUE constraint in the schema.
 */
export function createEdge(options: CreateEdgeOptions): EdgeEntity {
  const db = getDatabase();

  // Validate at app layer (no CHECK constraints in DB by design)
  EntityTypeSchema.parse(options.fromType);
  EntityTypeSchema.parse(options.toType);
  RelationTypeSchema.parse(options.relation);

  const existing = db
    .prepare(
      `SELECT * FROM edges
       WHERE from_id = ? AND from_type = ? AND to_id = ? AND to_type = ? AND relation = ?`,
    )
    .get(
      options.fromId,
      options.fromType,
      options.toId,
      options.toType,
      options.relation,
    ) as Record<string, unknown> | undefined;

  if (existing !== undefined) {
    return rowToEdge(existing);
  }

  const result = db
    .prepare(
      `INSERT INTO edges (from_id, from_type, to_id, to_type, relation)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      options.fromId,
      options.fromType,
      options.toId,
      options.toType,
      options.relation,
    );

  const row = db
    .prepare('SELECT * FROM edges WHERE id = ?')
    .get(result.lastInsertRowid) as Record<string, unknown>;
  return rowToEdge(row);
}

/**
 * Get all outgoing edges from an entity. Optionally filter by relation type.
 */
export function getEdgesFrom(
  id: string,
  type: EntityType,
  options?: { relation?: RelationType },
): EdgeEntity[] {
  const db = getDatabase();
  let query = 'SELECT * FROM edges WHERE from_id = ? AND from_type = ?';
  const params: unknown[] = [id, type];

  if (options?.relation !== undefined) {
    query += ' AND relation = ?';
    params.push(options.relation);
  }

  query += ' ORDER BY created_at';
  const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  return rows.map(rowToEdge);
}

/**
 * Get all incoming edges to an entity. Optionally filter by relation type.
 */
export function getEdgesTo(
  id: string,
  type: EntityType,
  options?: { relation?: RelationType },
): EdgeEntity[] {
  const db = getDatabase();
  let query = 'SELECT * FROM edges WHERE to_id = ? AND to_type = ?';
  const params: unknown[] = [id, type];

  if (options?.relation !== undefined) {
    query += ' AND relation = ?';
    params.push(options.relation);
  }

  query += ' ORDER BY created_at';
  const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  return rows.map(rowToEdge);
}

/**
 * Get all related entities (both directions) for graph traversal.
 * Returns a flat list of related entity references with direction metadata.
 */
export function getRelated(
  id: string,
  type: EntityType,
  options?: { relation?: RelationType },
): RelatedEntity[] {
  const outgoing = getEdgesFrom(id, type, { relation: options?.relation });
  const incoming = getEdgesTo(id, type, { relation: options?.relation });
  const results: RelatedEntity[] = [];

  for (const edge of outgoing) {
    results.push({
      entityId: edge.toId,
      entityType: edge.toType,
      relation: edge.relation,
      direction: 'outgoing',
      edgeId: edge.id,
    });
  }

  for (const edge of incoming) {
    results.push({
      entityId: edge.fromId,
      entityType: edge.fromType,
      relation: edge.relation,
      direction: 'incoming',
      edgeId: edge.id,
    });
  }

  return results;
}

/**
 * Delete an edge by ID or by from/to pair (deletes all relations between them).
 * Returns true if any edges were deleted, false otherwise.
 */
export function deleteEdge(
  idOrPair: number | { fromId: string; toId: string },
): boolean {
  const db = getDatabase();

  if (typeof idOrPair === 'number') {
    const result = db.prepare('DELETE FROM edges WHERE id = ?').run(idOrPair);
    return result.changes > 0;
  }

  const result = db
    .prepare('DELETE FROM edges WHERE from_id = ? AND to_id = ?')
    .run(idOrPair.fromId, idOrPair.toId);
  return result.changes > 0;
}
