// src/core/entities/refs.ts
import { getDatabase } from '../db/connection.js';
import { generateRefId, type RefId } from '../../types/ids.js';
import type { ConfidenceLevel, SourceType } from '../../types/enums.js';
import { ConfidenceLevelSchema, SourceTypeSchema } from '../../types/enums.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';

// ── Public interfaces ──────────────────────────────────────────────

export interface CreateRefOptions {
  title: string;
  content: string;
  confidence?: ConfidenceLevel;
  source?: SourceType;
  tags?: string[];
  version?: string | string[];
  versionScheme?: string;
}

export interface RefEntity {
  id: RefId;
  title: string;
  content: string;
  confidence: ConfidenceLevel;
  source: SourceType;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ListRefsOptions {
  tags?: string[];
  confidenceMin?: ConfidenceLevel;
  limit?: number;
}

export interface UpdateRefOptions {
  title?: string;
  content?: string;
  confidence?: ConfidenceLevel;
  source?: SourceType;
  tags?: string[];
}

// ── Confidence ordering ────────────────────────────────────────────

const CONFIDENCE_ORDER: readonly ConfidenceLevel[] = [
  'very-low',
  'low',
  'medium',
  'high',
  'very-high',
] as const;

function confidenceRank(level: ConfidenceLevel): number {
  return CONFIDENCE_ORDER.indexOf(level);
}

// ── Internal helpers ───────────────────────────────────────────────

function getTagsForRef(refId: string): string[] {
  const db = getDatabase();
  const rows = db
    .prepare('SELECT tag FROM ref_tags WHERE ref_id = ? ORDER BY tag')
    .all(refId) as Array<{ tag: string }>;
  return rows.map((r) => r.tag);
}

function rowToRef(
  row: Record<string, unknown>,
  tags: string[],
): RefEntity {
  return {
    id: row['id'] as RefId,
    title: row['title'] as string,
    content: row['content'] as string,
    confidence: ConfidenceLevelSchema.parse(row['confidence']),
    source: SourceTypeSchema.parse(row['source']),
    tags,
    createdAt: row['created_at'] as string,
    updatedAt: row['updated_at'] as string,
  };
}

// ── CRUD operations ────────────────────────────────────────────────

/**
 * Create a new quick reference. Embeds the content for semantic search.
 */
export async function createRef(options: CreateRefOptions): Promise<RefEntity> {
  const db = getDatabase();
  const id = generateRefId();
  const confidence = options.confidence ?? 'medium';
  const source = options.source ?? 'inferred';
  const tags = options.tags ?? [];

  // Insert ref + tags in a transaction
  db.transaction(() => {
    db.prepare(
      `INSERT INTO refs (id, title, content, confidence, source)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(id, options.title, options.content, confidence, source);

    if (tags.length > 0) {
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO ref_tags (ref_id, tag) VALUES (?, ?)',
      );
      for (const tag of tags) {
        insertTag.run(id, tag);
      }
    }

    // Insert versions
    const versions = options.version !== undefined
      ? (Array.isArray(options.version) ? options.version : [options.version])
      : [];
    const scheme = options.versionScheme ?? 'semver';
    const insertVersion = db.prepare(
      'INSERT OR IGNORE INTO ref_versions (ref_id, version, version_scheme) VALUES (?, ?, ?)',
    );
    for (const v of versions) {
      insertVersion.run(id, v, scheme);
    }
  })();

  // Embed for search (outside transaction — vec0 doesn't participate in transactions)
  const embeddingProvider = await createEmbeddingProvider('local');
  const embedding = await embeddingProvider.embed(
    `${options.title}\n${options.content}`,
  );
  const vectorStore = new SqliteVecStore(db);
  await vectorStore.upsert('ref_embeddings', 'ref_id', id, embedding);

  const created = getRef(id);
  if (created === null) throw new Error(`Failed to read back ref ${id}`);
  return created;
}

/**
 * Get a ref by ID. Returns null if not found.
 */
export function getRef(id: string): RefEntity | null {
  const db = getDatabase();
  const row = db
    .prepare('SELECT * FROM refs WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  return rowToRef(row, getTagsForRef(id));
}

/**
 * List refs with optional filtering by tags, confidence, and limit.
 */
export function listRefs(options: ListRefsOptions): RefEntity[] {
  const db = getDatabase();
  let query = 'SELECT * FROM refs';
  const conditions: string[] = [];
  const params: unknown[] = [];

  // Tag filtering via subquery
  if (options.tags !== undefined && options.tags.length > 0) {
    const placeholders = options.tags.map(() => '?').join(', ');
    conditions.push(
      `id IN (SELECT ref_id FROM ref_tags WHERE tag IN (${placeholders}))`,
    );
    params.push(...options.tags);
  }

  // Confidence filtering via ordered enum (app-layer filtering)
  // We filter in SQL for the easy cases and post-filter for confidence ordering
  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY created_at DESC';

  if (options.limit !== undefined && options.confidenceMin === undefined) {
    // Only apply SQL LIMIT when we don't need post-filtering by confidence
    query += ' LIMIT ?';
    params.push(options.limit);
  }

  const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  let refs = rows.map((row) => rowToRef(row, getTagsForRef(row['id'] as string)));

  // Post-filter by confidence minimum (ordered enum, not a simple SQL comparison)
  if (options.confidenceMin !== undefined) {
    const minRank = confidenceRank(options.confidenceMin);
    refs = refs.filter((r) => confidenceRank(r.confidence) >= minRank);

    // Apply limit after confidence filtering
    if (options.limit !== undefined) {
      refs = refs.slice(0, options.limit);
    }
  }

  return refs;
}

/**
 * Update a ref. Returns the updated entity or null if not found.
 * Re-embeds if title or content changes.
 */
export async function updateRef(
  id: string,
  options: UpdateRefOptions,
): Promise<RefEntity | null> {
  const db = getDatabase();

  // Check existence
  const existing = db
    .prepare('SELECT * FROM refs WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (existing === undefined) return null;

  const setClauses: string[] = ["updated_at = datetime('now')"];
  const params: unknown[] = [];

  if (options.title !== undefined) {
    setClauses.push('title = ?');
    params.push(options.title);
  }
  if (options.content !== undefined) {
    setClauses.push('content = ?');
    params.push(options.content);
  }
  if (options.confidence !== undefined) {
    setClauses.push('confidence = ?');
    params.push(options.confidence);
  }
  if (options.source !== undefined) {
    setClauses.push('source = ?');
    params.push(options.source);
  }

  params.push(id);

  db.transaction(() => {
    db.prepare(`UPDATE refs SET ${setClauses.join(', ')} WHERE id = ?`).run(
      ...params,
    );

    // Replace tags if provided (full replacement, not merge)
    if (options.tags !== undefined) {
      db.prepare('DELETE FROM ref_tags WHERE ref_id = ?').run(id);
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO ref_tags (ref_id, tag) VALUES (?, ?)',
      );
      for (const tag of options.tags) {
        insertTag.run(id, tag);
      }
    }
  })();

  // Re-embed if title or content changed
  if (options.title !== undefined || options.content !== undefined) {
    const updated = db
      .prepare('SELECT title, content FROM refs WHERE id = ?')
      .get(id) as { title: string; content: string };
    const embeddingProvider = await createEmbeddingProvider('local');
    const embedding = await embeddingProvider.embed(
      `${updated.title}\n${updated.content}`,
    );
    const vectorStore = new SqliteVecStore(db);
    await vectorStore.upsert('ref_embeddings', 'ref_id', id, embedding);
  }

  return getRef(id);
}

/**
 * Delete a ref and its associated data. Returns true if deleted, false if not found.
 */
export function deleteRef(id: string): boolean {
  const db = getDatabase();

  // Delete embedding outside transaction (vec0 virtual tables don't participate)
  db.prepare('DELETE FROM ref_embeddings WHERE ref_id = ?').run(id);

  // Wrap the rest in a transaction
  let changes = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM ref_tags WHERE ref_id = ?').run(id);
    db.prepare('DELETE FROM edges WHERE from_id = ? OR to_id = ?').run(id, id);
    const result = db.prepare('DELETE FROM refs WHERE id = ?').run(id);
    changes = result.changes;
  })();
  return changes > 0;
}
