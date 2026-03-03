// src/core/search/hybrid.ts
import { getDatabase } from '../db/connection.js';
import { vectorSearch } from './semantic.js';
import { keywordScore } from './keyword.js';
import { computeScore } from './scoring.js';
import { getPreview } from './preview.js';
import { computeVersionMultiplier, type StoredVersion } from './version.js';
import { detectEntityType } from '../../types/ids.js';
import type { SearchConfig, DisplayConfig, SummaryProfileConfig } from '../../config/schema.js';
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

/**
 * Fetch all stored versions for a given entity.
 * For chunks, pass the parent document_id — chunks inherit doc versions.
 */
function getEntityVersions(
  db: Database.Database,
  entityId: string,
  entityType: 'doc' | 'chunk' | 'ref' | 'example',
): StoredVersion[] {
  const tableMap: Record<string, { table: string; idCol: string }> = {
    doc: { table: 'document_versions', idCol: 'document_id' },
    chunk: { table: 'document_versions', idCol: 'document_id' },
    ref: { table: 'ref_versions', idCol: 'ref_id' },
    example: { table: 'example_versions', idCol: 'example_id' },
  };
  const mapping = tableMap[entityType];
  if (mapping === undefined) return [];
  return db
    .prepare(
      `SELECT version, version_scheme AS scheme FROM ${mapping.table} WHERE ${mapping.idCol} = ?`,
    )
    .all(entityId) as StoredVersion[];
}

/**
 * Look up the configurable weight multiplier for a given entity type.
 * Applied alongside the version multiplier in computeScore.
 */
function getEntityWeight(
  entityType: 'doc' | 'chunk' | 'ref' | 'example',
  searchConfig: SearchConfig,
): number {
  const weightMap: Record<'doc' | 'chunk' | 'ref' | 'example', number> = {
    doc: searchConfig.entity_weight_doc,
    chunk: searchConfig.entity_weight_chunk,
    ref: searchConfig.entity_weight_ref,
    example: searchConfig.entity_weight_example,
  };
  return weightMap[entityType];
}

export type EntityTypeFilter = 'doc' | 'chunk' | 'ref' | 'example' | 'all';

export interface SearchResult {
  id: string;
  entityType: 'doc' | 'chunk' | 'ref' | 'example';
  score: number;
  title: string;
  preview: string;
  tags: string[];
  contentLength: number;
  // doc/chunk specific (optional for refs/examples)
  collectionName?: string;
  breadcrumb?: string | null;
  documentId?: string;
  // ref specific
  confidence?: string;
  source?: string;
  // example specific
  language?: string;
  context?: string | null;
}

export interface HybridSearchOptions {
  query: string;
  limit: number;
  searchConfig: SearchConfig;
  displayConfig: DisplayConfig;
  collectionFilter?: string;
  typeFilter?: EntityTypeFilter;
  tagFilter?: string[];
  queryVersion?: string;
  summariesConfig?: { lazy_on_search: boolean };
  summaryProfile?: SummaryProfileConfig;
}

/**
 * Check whether a given entity type is included by the typeFilter.
 */
function isTypeIncluded(
  entityType: 'doc' | 'chunk' | 'ref' | 'example',
  typeFilter: EntityTypeFilter | undefined,
): boolean {
  if (typeFilter === undefined || typeFilter === 'all') return true;
  // 'doc' filter includes both doc and chunk results (they're the same source, different granularity)
  if (typeFilter === 'doc') return entityType === 'doc' || entityType === 'chunk';
  return entityType === typeFilter;
}

/**
 * Hybrid search combining document-level, chunk-level, ref, and example
 * vector search with keyword scoring, deduplication, and ranking.
 *
 * Searches all four embedding tables (document, chunk, ref, example) in parallel,
 * then scores, filters, deduplicates, and ranks the combined results.
 */
export async function hybridSearch(
  options: HybridSearchOptions,
): Promise<SearchResult[]> {
  const db = getDatabase();
  const { query, limit, searchConfig, displayConfig } = options;
  const overfetch = limit * searchConfig.overfetch_multiplier;

  // Determine which embedding tables to search based on typeFilter
  const searchDoc = isTypeIncluded('doc', options.typeFilter);
  const searchChunk = isTypeIncluded('chunk', options.typeFilter);
  const searchRef = isTypeIncluded('ref', options.typeFilter);
  const searchExample = isTypeIncluded('example', options.typeFilter);

  // Launch all applicable vector searches in parallel
  const [docVectorResults, chunkVectorResults, refVectorResults, exampleVectorResults] =
    await Promise.all([
      searchDoc
        ? vectorSearch({
            query,
            table: 'document_embeddings',
            idColumn: 'document_id',
            limit: overfetch,
          })
        : Promise.resolve([]),
      searchChunk
        ? vectorSearch({
            query,
            table: 'chunk_embeddings',
            idColumn: 'chunk_id',
            limit: overfetch,
          })
        : Promise.resolve([]),
      searchRef
        ? vectorSearch({
            query,
            table: 'ref_embeddings',
            idColumn: 'ref_id',
            limit: overfetch,
          })
        : Promise.resolve([]),
      searchExample
        ? vectorSearch({
            query,
            table: 'example_embeddings',
            idColumn: 'example_id',
            limit: overfetch,
          })
        : Promise.resolve([]),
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
    const storedVersions = getEntityVersions(db, doc.id, 'doc');
    const versionMult = computeVersionMultiplier(options.queryVersion, storedVersions, searchConfig);
    const docWeight = getEntityWeight('doc', searchConfig);
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: docWeight,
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
      versionMultiplier: versionMult,
      entityWeight: docWeight,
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
      tags,
    });
  }

  // Track document IDs that have already been lazily summarized
  // to avoid redundant calls when multiple chunks from the same document match
  const lazySummarizedDocIds = new Set<string>();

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
    // Chunks inherit versions from their parent document
    const storedVersions = getEntityVersions(db, chunk.document_id, 'chunk');
    const versionMult = computeVersionMultiplier(options.queryVersion, storedVersions, searchConfig);
    const chunkWeight = getEntityWeight('chunk', searchConfig);
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: true,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: chunkWeight,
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
      versionMultiplier: versionMult,
      entityWeight: chunkWeight,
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
      tags,
    });

    // Lazy summary: generate if missing and config says to
    if (
      options.summariesConfig?.lazy_on_search === true &&
      options.summaryProfile !== undefined &&
      chunk.summary === null &&
      !lazySummarizedDocIds.has(chunk.document_id)
    ) {
      lazySummarizedDocIds.add(chunk.document_id);
      const { generateChunkSummaries } = await import('../ingest/summaries.js');
      await generateChunkSummaries({
        documentId: chunk.document_id,
        summaryConfig: options.summaryProfile,
      });
      // Re-read chunk summary and update preview
      const refreshed = db
        .prepare('SELECT summary FROM chunks WHERE id = ?')
        .get(chunk.id) as { summary: string | null } | undefined;
      if (refreshed?.summary !== null && refreshed?.summary !== undefined) {
        const entry = resultMap.get(chunk.id);
        if (entry !== undefined) {
          entry.preview = getPreview(
            { summary: refreshed.summary, content: chunk.content },
            displayConfig,
            query,
          );
        }
      }
    }
  }

  // Process ref results
  for (const vr of refVectorResults) {
    const ref = db
      .prepare('SELECT id, title, content, confidence, source FROM refs WHERE id = ?')
      .get(vr.id) as
      | { id: string; title: string; content: string; confidence: string; source: string }
      | undefined;
    if (ref === undefined) continue;

    // Refs are not collection-scoped — skip collection filter for refs

    const tags = (
      db
        .prepare('SELECT tag FROM ref_tags WHERE ref_id = ? ORDER BY tag')
        .all(ref.id) as Array<{ tag: string }>
    ).map((r) => r.tag);

    // Apply tag filter
    if (options.tagFilter !== undefined && options.tagFilter.length > 0) {
      if (!options.tagFilter.some((t) => tags.includes(t))) continue;
    }

    const kwScore = keywordScore(
      query,
      { title: ref.title, content: ref.content, tags },
      searchConfig,
    );
    const refVersions = getEntityVersions(db, ref.id, 'ref');
    const versionMult = computeVersionMultiplier(options.queryVersion, refVersions, searchConfig);
    const refWeight = getEntityWeight('ref', searchConfig);
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: refWeight,
    });

    // Link boost for refs
    const linkBoost = baseScore >= searchConfig.link_boost_min_score
      ? computeLinkBoost(db, ref.id, searchConfig)
      : 0;
    const score = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: refWeight,
      linkBoost,
    });

    resultMap.set(ref.id, {
      id: ref.id,
      entityType: 'ref',
      score,
      title: ref.title,
      preview: getPreview({ summary: null, content: ref.content }, displayConfig, query),
      contentLength: ref.content.length,
      tags,
      confidence: ref.confidence,
      source: ref.source,
    });
  }

  // Process example results
  for (const vr of exampleVectorResults) {
    const example = db
      .prepare('SELECT id, title, content, language, context FROM examples WHERE id = ?')
      .get(vr.id) as
      | { id: string; title: string; content: string; language: string; context: string | null }
      | undefined;
    if (example === undefined) continue;

    // Examples are not collection-scoped — skip collection filter for examples

    const tags = (
      db
        .prepare('SELECT tag FROM example_tags WHERE example_id = ? ORDER BY tag')
        .all(example.id) as Array<{ tag: string }>
    ).map((r) => r.tag);

    // Apply tag filter
    if (options.tagFilter !== undefined && options.tagFilter.length > 0) {
      if (!options.tagFilter.some((t) => tags.includes(t))) continue;
    }

    const kwScore = keywordScore(
      query,
      { title: example.title, content: example.content, tags },
      searchConfig,
    );
    const exVersions = getEntityVersions(db, example.id, 'example');
    const versionMult = computeVersionMultiplier(options.queryVersion, exVersions, searchConfig);
    const exWeight = getEntityWeight('example', searchConfig);
    const baseScore = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: exWeight,
    });

    // Link boost for examples
    const linkBoost = baseScore >= searchConfig.link_boost_min_score
      ? computeLinkBoost(db, example.id, searchConfig)
      : 0;
    const score = computeScore({
      distance: vr.distance,
      keywordScore: kwScore,
      isChunk: false,
      searchConfig,
      versionMultiplier: versionMult,
      entityWeight: exWeight,
      linkBoost,
    });

    resultMap.set(example.id, {
      id: example.id,
      entityType: 'example',
      score,
      title: example.title,
      preview: getPreview({ summary: null, content: example.content }, displayConfig, query),
      contentLength: example.content.length,
      tags,
      language: example.language,
      context: example.context,
    });
  }

  // Sort by score descending, take top limit
  return Array.from(resultMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
