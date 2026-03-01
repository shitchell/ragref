// src/core/search/hybrid.ts
import { getDatabase } from '../db/connection.js';
import { vectorSearch } from './semantic.js';
import { keywordScore } from './keyword.js';
import { computeScore } from './scoring.js';
import { getPreview } from './preview.js';
import { detectEntityType } from '../../types/ids.js';
import type { SearchConfig, DisplayConfig } from '../../config/schema.js';
import type Database from 'better-sqlite3';

/**
 * Compute an additive link boost for an entity based on its graph edge count.
 * More edges = higher boost, up to `link_boost_factor`.
 * The boost scales linearly: each edge contributes factor/5, capped at factor.
 */
function computeLinkBoost(
  db: Database.Database,
  entityId: string,
  searchConfig: SearchConfig,
): number {
  const row = db
    .prepare('SELECT COUNT(*) as c FROM edges WHERE from_id = ? OR to_id = ?')
    .get(entityId, entityId) as { c: number };
  if (row.c === 0) return 0;
  return Math.min(
    searchConfig.link_boost_factor,
    row.c * (searchConfig.link_boost_factor / 5),
  );
}

export interface SearchResult {
  id: string;
  entityType: string;
  score: number;
  title: string;
  preview: string;
  collectionName?: string;
  contentLength: number;
  breadcrumb?: string | null;
  documentId?: string;
}

export interface HybridSearchOptions {
  query: string;
  limit: number;
  searchConfig: SearchConfig;
  displayConfig: DisplayConfig;
  collectionFilter?: string;
  typeFilter?: string;
  tagFilter?: string[];
}

/**
 * Hybrid search combining document-level and chunk-level vector search
 * with keyword scoring, deduplication, and ranking.
 */
export async function hybridSearch(
  options: HybridSearchOptions,
): Promise<SearchResult[]> {
  const db = getDatabase();
  const { query, limit, searchConfig, displayConfig } = options;
  const overfetch = limit * searchConfig.overfetch_multiplier;

  // Dual-granularity: search both document and chunk embeddings
  const [docVectorResults, chunkVectorResults] = await Promise.all([
    vectorSearch({
      query,
      table: 'document_embeddings',
      idColumn: 'document_id',
      limit: overfetch,
    }),
    vectorSearch({
      query,
      table: 'chunk_embeddings',
      idColumn: 'chunk_id',
      limit: overfetch,
    }),
  ]);

  // Score and collect results
  const resultMap = new Map<string, SearchResult>();

  // Process document-level results
  for (const vr of docVectorResults) {
    const doc = db
      .prepare(
        'SELECT id, title, content, collection_name, metadata FROM documents WHERE id = ?',
      )
      .get(vr.id) as
      | { id: string; title: string; content: string; collection_name: string; metadata: string }
      | undefined;
    if (doc === undefined) continue;

    // Apply collection filter
    if (options.collectionFilter !== undefined && doc.collection_name !== options.collectionFilter) {
      continue;
    }

    const tags = (
      db
        .prepare('SELECT tag FROM document_tags WHERE document_id = ?')
        .all(doc.id) as Array<{ tag: string }>
    ).map((r) => r.tag);

    // Apply tag filter
    if (options.tagFilter !== undefined && options.tagFilter.length > 0) {
      if (!options.tagFilter.some((t) => tags.includes(t))) continue;
    }

    const kwScore = keywordScore(query, { title: doc.title, content: doc.content, tags }, searchConfig);
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
    });

    // Only apply link boost when base score exceeds minimum threshold
    const linkBoost = baseScore >= searchConfig.link_boost_min_score
      ? computeLinkBoost(db, doc.id, searchConfig)
      : 0;
    const score = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      linkBoost,
    });

    resultMap.set(doc.id, {
      id: doc.id,
      entityType: 'doc',
      score,
      title: doc.title,
      preview: getPreview({ summary: null, content: doc.content }, displayConfig, query),
      collectionName: doc.collection_name,
      contentLength: doc.content.length,
    });
  }

  // Process chunk-level results
  for (const vr of chunkVectorResults) {
    const chunk = db
      .prepare(
        'SELECT c.id, c.document_id, c.title, c.content, c.breadcrumb, c.summary, d.title as doc_title, d.collection_name FROM chunks c JOIN documents d ON c.document_id = d.id WHERE c.id = ?',
      )
      .get(vr.id) as
      | {
          id: string;
          document_id: string;
          title: string | null;
          content: string;
          breadcrumb: string | null;
          summary: string | null;
          doc_title: string;
          collection_name: string;
        }
      | undefined;
    if (chunk === undefined) continue;

    // Apply collection filter
    if (options.collectionFilter !== undefined && chunk.collection_name !== options.collectionFilter) {
      continue;
    }

    // Get parent doc tags for keyword scoring
    const tags = (
      db
        .prepare('SELECT tag FROM document_tags WHERE document_id = ?')
        .all(chunk.document_id) as Array<{ tag: string }>
    ).map((r) => r.tag);

    // Apply tag filter
    if (options.tagFilter !== undefined && options.tagFilter.length > 0) {
      if (!options.tagFilter.some((t) => tags.includes(t))) continue;
    }

    const chunkTitle = chunk.title ?? chunk.doc_title;
    const kwScore = keywordScore(
      query,
      { title: chunkTitle, content: chunk.content, tags },
      searchConfig,
    );
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: true,
      searchConfig,
    });

    // Link boost: check chunk first, then fall back to parent document.
    // Only apply when base score exceeds minimum threshold.
    let linkBoost = 0;
    if (baseScore >= searchConfig.link_boost_min_score) {
      linkBoost = computeLinkBoost(db, chunk.id, searchConfig);
      if (linkBoost === 0) {
        linkBoost = computeLinkBoost(db, chunk.document_id, searchConfig);
      }
    }
    const score = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: true,
      searchConfig,
      linkBoost,
    });

    // Dedup by document_id — keep whichever scored higher
    const existingDocResult = resultMap.get(chunk.document_id);
    if (existingDocResult !== undefined && existingDocResult.score >= score) {
      continue;
    }

    // If doc result exists with lower score, replace it
    if (existingDocResult !== undefined) {
      resultMap.delete(chunk.document_id);
    }

    const displayTitle = chunk.title !== null
      ? `${chunk.doc_title} > ${chunk.title}`
      : chunk.doc_title;

    resultMap.set(chunk.id, {
      id: chunk.id,
      entityType: 'chunk',
      score,
      title: displayTitle,
      preview: getPreview({ summary: chunk.summary, content: chunk.content }, displayConfig, query),
      collectionName: chunk.collection_name,
      contentLength: chunk.content.length,
      breadcrumb: chunk.breadcrumb,
      documentId: chunk.document_id,
    });
  }

  // Sort by score descending, take top limit
  return Array.from(resultMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
