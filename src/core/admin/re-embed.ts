// src/core/admin/re-embed.ts
import { getDatabase } from '../db/connection.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';

// ── Public interfaces ──────────────────────────────────────────────

export interface ReEmbedOptions {
  embeddingProvider: string;
  collectionName?: string;
}

export interface ReEmbedResult {
  documents: number;
  chunks: number;
  refs: number;
  examples: number;
  failed: number;
}

// ── Content truncation limit (first N chars for embedding) ─────────

const EMBED_CHAR_LIMIT = 8000;

// ── Implementation ─────────────────────────────────────────────────

/**
 * Re-embed all entities (documents, chunks, refs, examples) using a
 * specified embedding provider. Upserts new vectors into vec0 tables.
 *
 * When `collectionName` is specified, only documents and chunks in that
 * collection are re-embedded. Refs and examples are not collection-scoped,
 * so they are skipped when filtering by collection.
 */
export async function reEmbed(options: ReEmbedOptions): Promise<ReEmbedResult> {
  const db = getDatabase();
  const provider = await createEmbeddingProvider(options.embeddingProvider);
  const vectorStore = new SqliteVecStore(db);

  const result: ReEmbedResult = {
    documents: 0,
    chunks: 0,
    refs: 0,
    examples: 0,
    failed: 0,
  };

  // ── Documents ──────────────────────────────────────────────────

  {
    let query = 'SELECT id, content FROM documents';
    const params: unknown[] = [];

    if (options.collectionName !== undefined) {
      query += ' WHERE collection_name = ?';
      params.push(options.collectionName);
    }

    const docs = db.prepare(query).all(...params) as Array<{
      id: string;
      content: string;
    }>;

    for (const doc of docs) {
      try {
        const embedding = await provider.embed(
          doc.content.slice(0, EMBED_CHAR_LIMIT),
        );
        await vectorStore.upsert(
          'document_embeddings',
          'document_id',
          doc.id,
          embedding,
        );
        result.documents++;
      } catch {
        result.failed++;
      }
    }
  }

  // ── Chunks ─────────────────────────────────────────────────────

  {
    let query = 'SELECT c.id, c.content FROM chunks c';
    const params: unknown[] = [];

    if (options.collectionName !== undefined) {
      query += ' JOIN documents d ON c.document_id = d.id WHERE d.collection_name = ?';
      params.push(options.collectionName);
    }

    const chunks = db.prepare(query).all(...params) as Array<{
      id: string;
      content: string;
    }>;

    for (const chunk of chunks) {
      try {
        const embedding = await provider.embed(
          chunk.content.slice(0, EMBED_CHAR_LIMIT),
        );
        await vectorStore.upsert(
          'chunk_embeddings',
          'chunk_id',
          chunk.id,
          embedding,
        );
        result.chunks++;
      } catch {
        result.failed++;
      }
    }
  }

  // ── Refs (skipped when collection filter is active) ────────────

  if (options.collectionName === undefined) {
    const refs = db.prepare('SELECT id, title, content FROM refs').all() as Array<{
      id: string;
      title: string;
      content: string;
    }>;

    for (const ref of refs) {
      try {
        const text = `${ref.title}\n${ref.content}`;
        const embedding = await provider.embed(
          text.slice(0, EMBED_CHAR_LIMIT),
        );
        await vectorStore.upsert(
          'ref_embeddings',
          'ref_id',
          ref.id,
          embedding,
        );
        result.refs++;
      } catch {
        result.failed++;
      }
    }
  }

  // ── Examples (skipped when collection filter is active) ────────

  if (options.collectionName === undefined) {
    const examples = db.prepare('SELECT id, title, content FROM examples').all() as Array<{
      id: string;
      title: string;
      content: string;
    }>;

    for (const example of examples) {
      try {
        const text = `${example.title}\n${example.content}`;
        const embedding = await provider.embed(
          text.slice(0, EMBED_CHAR_LIMIT),
        );
        await vectorStore.upsert(
          'example_embeddings',
          'example_id',
          example.id,
          embedding,
        );
        result.examples++;
      } catch {
        result.failed++;
      }
    }
  }

  // ── Update embedding_model in meta table ───────────────────────

  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('embedding_model', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(provider.modelId);

  return result;
}
