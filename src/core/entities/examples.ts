// src/core/entities/examples.ts
import { getDatabase } from '../db/connection.js';
import { generateExpId, type ExpId } from '../../types/ids.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';

// ── Public interfaces ──────────────────────────────────────────────

export interface CreateExampleOptions {
  title: string;
  content: string;
  language?: string;
  context?: string;
  tags?: string[];
  version?: string | string[];
  versionScheme?: string;
}

export interface ExampleEntity {
  id: ExpId;
  title: string;
  content: string;
  language: string;
  context: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ListExamplesOptions {
  tags?: string[];
  language?: string;
  limit?: number;
}

export interface UpdateExampleOptions {
  title?: string;
  content?: string;
  language?: string;
  context?: string;
  tags?: string[];
}

// ── Internal helpers ───────────────────────────────────────────────

function getTagsForExample(exampleId: string): string[] {
  const db = getDatabase();
  const rows = db
    .prepare('SELECT tag FROM example_tags WHERE example_id = ? ORDER BY tag')
    .all(exampleId) as Array<{ tag: string }>;
  return rows.map((r) => r.tag);
}

function rowToExample(
  row: Record<string, unknown>,
  tags: string[],
): ExampleEntity {
  return {
    id: row['id'] as ExpId,
    title: row['title'] as string,
    content: row['content'] as string,
    language: row['language'] as string,
    context: (row['context'] as string | null) ?? null,
    tags,
    createdAt: row['created_at'] as string,
    updatedAt: row['updated_at'] as string,
  };
}

// ── CRUD operations ────────────────────────────────────────────────

/**
 * Create a new example. Embeds the content for semantic search.
 */
export async function createExample(options: CreateExampleOptions): Promise<ExampleEntity> {
  const db = getDatabase();
  const id = generateExpId();
  const language = options.language ?? 'typescript';
  const context = options.context ?? null;
  const tags = options.tags ?? [];

  // Insert example + tags in a transaction
  db.transaction(() => {
    db.prepare(
      `INSERT INTO examples (id, title, content, language, context)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(id, options.title, options.content, language, context);

    if (tags.length > 0) {
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO example_tags (example_id, tag) VALUES (?, ?)',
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
      'INSERT OR IGNORE INTO example_versions (example_id, version, version_scheme) VALUES (?, ?, ?)',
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
  await vectorStore.upsert('example_embeddings', 'example_id', id, embedding);

  const created = getExample(id);
  if (created === null) throw new Error(`Failed to read back example ${id}`);
  return created;
}

/**
 * Get an example by ID. Returns null if not found.
 */
export function getExample(id: string): ExampleEntity | null {
  const db = getDatabase();
  const row = db
    .prepare('SELECT * FROM examples WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (row === undefined) return null;
  return rowToExample(row, getTagsForExample(id));
}

/**
 * List examples with optional filtering by tags, language, and limit.
 */
export function listExamples(options: ListExamplesOptions): ExampleEntity[] {
  const db = getDatabase();
  let query = 'SELECT * FROM examples';
  const conditions: string[] = [];
  const params: unknown[] = [];

  // Tag filtering via subquery
  if (options.tags !== undefined && options.tags.length > 0) {
    const placeholders = options.tags.map(() => '?').join(', ');
    conditions.push(
      `id IN (SELECT example_id FROM example_tags WHERE tag IN (${placeholders}))`,
    );
    params.push(...options.tags);
  }

  // Language filtering (exact match)
  if (options.language !== undefined) {
    conditions.push('language = ?');
    params.push(options.language);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY created_at DESC';

  if (options.limit !== undefined) {
    query += ' LIMIT ?';
    params.push(options.limit);
  }

  const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => rowToExample(row, getTagsForExample(row['id'] as string)));
}

/**
 * Update an example. Returns the updated entity or null if not found.
 * Re-embeds if title or content changes.
 */
export async function updateExample(
  id: string,
  options: UpdateExampleOptions,
): Promise<ExampleEntity | null> {
  const db = getDatabase();

  // Check existence
  const existing = db
    .prepare('SELECT * FROM examples WHERE id = ?')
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
  if (options.language !== undefined) {
    setClauses.push('language = ?');
    params.push(options.language);
  }
  if (options.context !== undefined) {
    setClauses.push('context = ?');
    params.push(options.context);
  }

  params.push(id);

  db.transaction(() => {
    db.prepare(`UPDATE examples SET ${setClauses.join(', ')} WHERE id = ?`).run(
      ...params,
    );

    // Replace tags if provided (full replacement, not merge)
    if (options.tags !== undefined) {
      db.prepare('DELETE FROM example_tags WHERE example_id = ?').run(id);
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO example_tags (example_id, tag) VALUES (?, ?)',
      );
      for (const tag of options.tags) {
        insertTag.run(id, tag);
      }
    }
  })();

  // Re-embed if title or content changed
  if (options.title !== undefined || options.content !== undefined) {
    const updated = db
      .prepare('SELECT title, content FROM examples WHERE id = ?')
      .get(id) as { title: string; content: string };
    const embeddingProvider = await createEmbeddingProvider('local');
    const embedding = await embeddingProvider.embed(
      `${updated.title}\n${updated.content}`,
    );
    const vectorStore = new SqliteVecStore(db);
    await vectorStore.upsert('example_embeddings', 'example_id', id, embedding);
  }

  return getExample(id);
}

/**
 * Delete an example and its associated data. Returns true if deleted, false if not found.
 */
export function deleteExample(id: string): boolean {
  const db = getDatabase();

  // Delete embedding outside transaction (vec0 virtual tables don't participate)
  db.prepare('DELETE FROM example_embeddings WHERE example_id = ?').run(id);

  // Wrap the rest in a transaction
  let changes = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM example_tags WHERE example_id = ?').run(id);
    db.prepare('DELETE FROM edges WHERE from_id = ? OR to_id = ?').run(id, id);
    const result = db.prepare('DELETE FROM examples WHERE id = ?').run(id);
    changes = result.changes;
  })();
  return changes > 0;
}
