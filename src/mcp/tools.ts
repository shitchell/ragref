// src/mcp/tools.ts — MCP read-only tool handlers + registration
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { hybridSearch, type EntityTypeFilter } from '../core/search/hybrid.js';
import { listCollections } from '../core/admin/collections.js';
import { getRelated } from '../core/graph/edges.js';
import { detectEntityType } from '../types/ids.js';
import { RelationTypeSchema } from '../types/enums.js';
import type { RelationType } from '../types/enums.js';
import { getDatabase } from '../core/db/connection.js';
import type { RagrefConfig } from '../config/schema.js';

// ── Helpers ─────────────────────────────────────────────────────────

function textResult(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string): CallToolResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

// ── Row types (from SQL) ────────────────────────────────────────────

interface DocRow {
  id: string;
  title: string;
  content: string;
  collection_name: string;
  source_path: string;
  format: string;
  content_hash: string;
  metadata: string;
  created_at: string;
  updated_at: string;
}

interface ChunkRow {
  id: string;
  document_id: string;
  chunk_index: number;
  title: string | null;
  content: string;
  breadcrumb: string | null;
  summary: string | null;
  token_estimate: number;
  created_at: string;
}

interface RefRow {
  id: string;
  title: string;
  content: string;
  confidence: string;
  source: string;
  created_at: string;
  updated_at: string;
}

interface ExampleRow {
  id: string;
  title: string;
  content: string;
  language: string;
  context: string | null;
  created_at: string;
  updated_at: string;
}

interface TagRow {
  tag: string;
}

interface CountRow {
  count: number;
}

// ── Tool handlers ───────────────────────────────────────────────────

/**
 * Search the knowledge base using hybrid (semantic + keyword) search.
 */
export async function handleSearch(
  params: {
    query: string;
    collection?: string;
    type?: string;
    tags?: string[];
    version?: string;
    limit?: number;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  const limit = params.limit ?? config.search.default_limit;

  // Validate type filter if provided
  let typeFilter: EntityTypeFilter | undefined;
  if (params.type !== undefined) {
    const validTypes = ['doc', 'chunk', 'ref', 'example', 'all'] as const;
    if (!validTypes.includes(params.type as EntityTypeFilter)) {
      return errorResult(`Invalid type filter: ${params.type}. Must be one of: ${validTypes.join(', ')}`);
    }
    typeFilter = params.type as EntityTypeFilter;
  }

  const results = await hybridSearch({
    query: params.query,
    limit,
    searchConfig: config.search,
    displayConfig: config.display,
    collectionFilter: params.collection,
    typeFilter,
    tagFilter: params.tags,
    queryVersion: params.version,
  });

  return textResult(results);
}

/**
 * Show full details for any entity by ID.
 * Uses the ID prefix to detect entity type, then fetches from the appropriate table.
 */
export async function handleShow(
  params: { id: string },
): Promise<CallToolResult> {
  const entityType = detectEntityType(params.id);
  if (entityType === null) {
    return errorResult(`Unknown entity type for ID: ${params.id}`);
  }

  const db = getDatabase();

  switch (entityType) {
    case 'doc': {
      const row = db
        .prepare('SELECT * FROM documents WHERE id = ?')
        .get(params.id) as DocRow | undefined;
      if (row === undefined) {
        return errorResult(`Document not found: ${params.id}`);
      }
      const tags = (
        db
          .prepare('SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag')
          .all(params.id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM document_versions WHERE document_id = ? ORDER BY version')
          .all(params.id) as Array<{ version: string }>
      ).map((r) => r.version);
      return textResult({
        id: row.id,
        title: row.title,
        content: row.content,
        collectionName: row.collection_name,
        sourcePath: row.source_path,
        format: row.format,
        contentHash: row.content_hash,
        metadata: JSON.parse(row.metadata) as unknown,
        tags,
        versions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }

    case 'chunk': {
      const row = db
        .prepare('SELECT * FROM chunks WHERE id = ?')
        .get(params.id) as ChunkRow | undefined;
      if (row === undefined) {
        return errorResult(`Chunk not found: ${params.id}`);
      }
      // Inherit tags from parent document
      const tags = (
        db
          .prepare('SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag')
          .all(row.document_id) as TagRow[]
      ).map((r) => r.tag);
      return textResult({
        id: row.id,
        documentId: row.document_id,
        chunkIndex: row.chunk_index,
        title: row.title,
        content: row.content,
        breadcrumb: row.breadcrumb,
        summary: row.summary,
        tokenEstimate: row.token_estimate,
        tags,
        createdAt: row.created_at,
      });
    }

    case 'ref': {
      const row = db
        .prepare('SELECT * FROM refs WHERE id = ?')
        .get(params.id) as RefRow | undefined;
      if (row === undefined) {
        return errorResult(`Ref not found: ${params.id}`);
      }
      const tags = (
        db
          .prepare('SELECT tag FROM ref_tags WHERE ref_id = ? ORDER BY tag')
          .all(params.id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM ref_versions WHERE ref_id = ? ORDER BY version')
          .all(params.id) as Array<{ version: string }>
      ).map((r) => r.version);
      return textResult({
        id: row.id,
        title: row.title,
        content: row.content,
        confidence: row.confidence,
        source: row.source,
        tags,
        versions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }

    case 'example': {
      const row = db
        .prepare('SELECT * FROM examples WHERE id = ?')
        .get(params.id) as ExampleRow | undefined;
      if (row === undefined) {
        return errorResult(`Example not found: ${params.id}`);
      }
      const tags = (
        db
          .prepare('SELECT tag FROM example_tags WHERE example_id = ? ORDER BY tag')
          .all(params.id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM example_versions WHERE example_id = ? ORDER BY version')
          .all(params.id) as Array<{ version: string }>
      ).map((r) => r.version);
      return textResult({
        id: row.id,
        title: row.title,
        content: row.content,
        language: row.language,
        context: row.context,
        tags,
        versions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }
  }
}

/**
 * Get entities related to a given entity via graph edges.
 */
export async function handleRelated(
  params: { id: string; relation?: string },
): Promise<CallToolResult> {
  const entityType = detectEntityType(params.id);
  if (entityType === null) {
    return errorResult(`Unknown entity type for ID: ${params.id}`);
  }

  // Validate relation if provided
  let relation: RelationType | undefined;
  if (params.relation !== undefined) {
    const parsed = RelationTypeSchema.safeParse(params.relation);
    if (!parsed.success) {
      return errorResult(
        `Invalid relation type: ${params.relation}. Must be one of: ${RelationTypeSchema.options.join(', ')}`,
      );
    }
    relation = parsed.data;
  }

  const related = getRelated(params.id, entityType, { relation });
  return textResult(related);
}

/**
 * List all collections with document and chunk counts.
 */
export async function handleCollections(): Promise<CallToolResult> {
  const collections = listCollections();
  return textResult(collections);
}

/**
 * Get aggregate entity counts across the knowledge base.
 */
export async function handleStats(): Promise<CallToolResult> {
  const db = getDatabase();

  const COUNTABLE_TABLES = ['collections', 'documents', 'chunks', 'refs', 'examples', 'edges'] as const;
  type CountableTable = typeof COUNTABLE_TABLES[number];

  const count = (table: CountableTable): number => {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as CountRow;
    return row.count;
  };

  return textResult({
    collections: count('collections'),
    documents: count('documents'),
    chunks: count('chunks'),
    refs: count('refs'),
    examples: count('examples'),
    edges: count('edges'),
  });
}

// ── Registration ────────────────────────────────────────────────────

/**
 * Register all read-only tools on the MCP server.
 * Uses the deprecated `server.tool()` API which is still functional.
 */
export function registerReadTools(server: McpServer, config: RagrefConfig): void {
  server.tool(
    'search',
    'Search the ragref knowledge base. Returns scored results combining semantic similarity and keyword matching. Quick references (refs) are curated knowledge — check those first.',
    {
      query: z.string().describe('The search query'),
      collection: z.string().optional().describe('Filter to a specific collection'),
      type: z.enum(['doc', 'chunk', 'ref', 'example', 'all']).optional().describe('Filter by entity type'),
      tags: z.array(z.string()).optional().describe('Filter to entities with any of these tags'),
      version: z.string().optional().describe('Boost results matching this version (semver)'),
      limit: z.number().optional().describe('Max results to return (default: 10)'),
    },
    async (params) => handleSearch(params, config),
  );

  server.tool(
    'show',
    'Show full details for any entity by ID. Supports documents (DOC...), chunks (DOC...N), refs (REF...), and examples (EXP...). Returns complete content, tags, versions, and metadata.',
    {
      id: z.string().describe('The entity ID (e.g., DOC01JM..., REF01JM..., EXP01JM...)'),
    },
    async (params) => handleShow(params),
  );

  server.tool(
    'related',
    'Get entities related to a given entity via graph edges. Shows both incoming and outgoing relationships with direction metadata.',
    {
      id: z.string().describe('The entity ID to find relations for'),
      relation: z.enum([
        'related_to',
        'derived_from',
        'contradicts',
        'supersedes',
        'documents',
        'references',
        'demonstrates',
      ]).optional().describe('Filter by relation type'),
    },
    async (params) => handleRelated(params),
  );

  server.tool(
    'collections',
    'List all collections in the knowledge base with document counts, chunk counts, and profile info.',
    {},
    async () => handleCollections(),
  );

  server.tool(
    'stats',
    'Get aggregate entity counts across the knowledge base: collections, documents, chunks, refs, examples, and edges.',
    {},
    async () => handleStats(),
  );
}
