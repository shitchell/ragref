// src/core/search/semantic.ts
import { getDatabase } from '../db/connection.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';
import type { SearchConfig } from '../../config/schema.js';

export interface VectorResult {
  id: string;
  distance: number;
}

/**
 * Search a vec0 table for nearest neighbors to the query embedding.
 */
export async function vectorSearch(options: {
  query: string;
  table: string;
  idColumn: string;
  limit: number;
  embeddingProvider?: string;
}): Promise<VectorResult[]> {
  const db = getDatabase();
  const provider = await createEmbeddingProvider(options.embeddingProvider ?? 'local');
  const queryEmbedding = await provider.embed(options.query);
  const store = new SqliteVecStore(db);

  return store.findNearest(options.table, options.idColumn, queryEmbedding, options.limit);
}
