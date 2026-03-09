// src/mcp/tools.ts — MCP tool handlers + registration
import * as path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { hybridSearch, type EntityTypeFilter } from '../core/search/hybrid.js';
import { listCollections } from '../core/admin/collections.js';
import { createEdge, getRelated } from '../core/graph/edges.js';
import { detectEntityType } from '../types/ids.js';
import { ConfidenceLevelSchema, RelationTypeSchema, SourceTypeSchema } from '../types/enums.js';
import type { ConfidenceLevel, RelationType, SourceType } from '../types/enums.js';
import { getDatabase } from '../core/db/connection.js';
import { createRef } from '../core/entities/refs.js';
import { createExample } from '../core/entities/examples.js';
import { ingestFile } from '../core/ingest/pipeline.js';
import { resolveProfile } from '../config/profiles.js';
import { GoldQuerySchema, loadGoldQueries } from '../eval/queries.js';
import { runEval } from '../eval/runner.js';
import { runCompare } from '../eval/compare.js';
import { loadResult } from '../eval/results.js';
import { formatScoreboard } from '../eval/report.js';
import type { GoldQuery } from '../eval/queries.js';
import type { RagrefConfig, SearchConfig } from '../config/schema.js';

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

// ── Shared entity lookup ────────────────────────────────────────────

/**
 * Result of looking up an entity by ID.
 * On success, `data` contains the fully-resolved entity object.
 * On failure, `error` describes what went wrong.
 */
export type LookupEntityResult =
  | { ok: true; entityType: 'doc' | 'chunk' | 'ref' | 'example'; data: Record<string, unknown> }
  | { ok: false; error: string };

/**
 * Look up any entity by ID, returning its full data.
 * Shared between the `show` MCP tool and the entity resource handler.
 */
export function lookupEntity(id: string): LookupEntityResult {
  const entityType = detectEntityType(id);
  if (entityType === null) {
    return { ok: false, error: `Unknown entity type for ID: ${id}` };
  }

  const db = getDatabase();

  switch (entityType) {
    case 'doc': {
      const row = db
        .prepare('SELECT * FROM documents WHERE id = ?')
        .get(id) as DocRow | undefined;
      if (row === undefined) {
        return { ok: false, error: `Document not found: ${id}` };
      }
      const tags = (
        db
          .prepare('SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag')
          .all(id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM document_versions WHERE document_id = ? ORDER BY version')
          .all(id) as Array<{ version: string }>
      ).map((r) => r.version);
      return {
        ok: true,
        entityType,
        data: {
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
        },
      };
    }

    case 'chunk': {
      const row = db
        .prepare('SELECT * FROM chunks WHERE id = ?')
        .get(id) as ChunkRow | undefined;
      if (row === undefined) {
        return { ok: false, error: `Chunk not found: ${id}` };
      }
      const tags = (
        db
          .prepare('SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag')
          .all(row.document_id) as TagRow[]
      ).map((r) => r.tag);
      return {
        ok: true,
        entityType,
        data: {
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
        },
      };
    }

    case 'ref': {
      const row = db
        .prepare('SELECT * FROM refs WHERE id = ?')
        .get(id) as RefRow | undefined;
      if (row === undefined) {
        return { ok: false, error: `Ref not found: ${id}` };
      }
      const tags = (
        db
          .prepare('SELECT tag FROM ref_tags WHERE ref_id = ? ORDER BY tag')
          .all(id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM ref_versions WHERE ref_id = ? ORDER BY version')
          .all(id) as Array<{ version: string }>
      ).map((r) => r.version);
      return {
        ok: true,
        entityType,
        data: {
          id: row.id,
          title: row.title,
          content: row.content,
          confidence: row.confidence,
          source: row.source,
          tags,
          versions,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    }

    case 'example': {
      const row = db
        .prepare('SELECT * FROM examples WHERE id = ?')
        .get(id) as ExampleRow | undefined;
      if (row === undefined) {
        return { ok: false, error: `Example not found: ${id}` };
      }
      const tags = (
        db
          .prepare('SELECT tag FROM example_tags WHERE example_id = ? ORDER BY tag')
          .all(id) as TagRow[]
      ).map((r) => r.tag);
      const versions = (
        db
          .prepare('SELECT version FROM example_versions WHERE example_id = ? ORDER BY version')
          .all(id) as Array<{ version: string }>
      ).map((r) => r.version);
      return {
        ok: true,
        entityType,
        data: {
          id: row.id,
          title: row.title,
          content: row.content,
          language: row.language,
          context: row.context,
          tags,
          versions,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    }
  }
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
  const result = lookupEntity(params.id);
  if (!result.ok) {
    return errorResult(result.error);
  }
  return textResult(result.data);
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

// ── CRUD tool handlers ──────────────────────────────────────────────

/**
 * Create a new quick reference.
 */
export async function handleRefAdd(
  params: {
    title: string;
    content: string;
    confidence?: ConfidenceLevel;
    source?: SourceType;
    tags?: string[];
    version?: string | string[];
    versionScheme?: string;
  },
): Promise<CallToolResult> {
  const ref = await createRef({
    title: params.title,
    content: params.content,
    confidence: params.confidence,
    source: params.source,
    tags: params.tags,
    version: params.version,
    versionScheme: params.versionScheme,
  });
  return textResult(ref);
}

/**
 * Search for refs only (wraps hybridSearch with typeFilter: 'ref').
 */
export async function handleRefSearch(
  params: {
    query: string;
    tags?: string[];
    version?: string;
    limit?: number;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  const limit = params.limit ?? config.search.default_limit;

  const results = await hybridSearch({
    query: params.query,
    limit,
    searchConfig: config.search,
    displayConfig: config.display,
    typeFilter: 'ref',
    tagFilter: params.tags,
    queryVersion: params.version,
  });

  return textResult(results);
}

/**
 * Create a new code example.
 */
export async function handleExampleAdd(
  params: {
    title: string;
    content: string;
    language?: string;
    context?: string;
    tags?: string[];
    version?: string | string[];
    versionScheme?: string;
  },
): Promise<CallToolResult> {
  const example = await createExample({
    title: params.title,
    content: params.content,
    language: params.language,
    context: params.context,
    tags: params.tags,
    version: params.version,
    versionScheme: params.versionScheme,
  });
  return textResult(example);
}

/**
 * Search for examples only (wraps hybridSearch with typeFilter: 'example').
 */
export async function handleExampleSearch(
  params: {
    query: string;
    tags?: string[];
    version?: string;
    limit?: number;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  const limit = params.limit ?? config.search.default_limit;

  const results = await hybridSearch({
    query: params.query,
    limit,
    searchConfig: config.search,
    displayConfig: config.display,
    typeFilter: 'example',
    tagFilter: params.tags,
    queryVersion: params.version,
  });

  return textResult(results);
}

/**
 * Ingest a file into the knowledge base.
 */
export async function handleIngestFile(
  params: {
    filePath: string;
    collectionName: string;
    docsDir?: string;
    tags?: string[];
    version?: string | string[];
    versionScheme?: string;
    formatOverride?: string;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  const docsDir = params.docsDir ?? path.dirname(params.filePath);
  const { profile } = resolveProfile(config, { collectionName: params.collectionName });

  const result = await ingestFile({
    filePath: params.filePath,
    collectionName: params.collectionName,
    docsDir,
    profile,
    tags: params.tags,
    version: params.version,
    versionScheme: params.versionScheme,
    formatOverride: params.formatOverride,
  });

  return textResult(result);
}

/**
 * Create a graph edge between two entities.
 */
export async function handleGraphLink(
  params: {
    fromId: string;
    toId: string;
    relation: RelationType;
  },
): Promise<CallToolResult> {
  const fromType = detectEntityType(params.fromId);
  if (fromType === null) {
    return errorResult(`Unknown entity type for fromId: ${params.fromId}`);
  }

  const toType = detectEntityType(params.toId);
  if (toType === null) {
    return errorResult(`Unknown entity type for toId: ${params.toId}`);
  }

  const edge = createEdge({
    fromId: params.fromId,
    fromType,
    toId: params.toId,
    toType,
    relation: params.relation,
  });

  return textResult(edge);
}

// ── Eval tool handlers ──────────────────────────────────────────────

/**
 * Resolve gold queries from either an inline JSON array or a file path string.
 * When `queries` is a string, it's treated as a file path to load from.
 * When `queries` is an array, it's validated as inline gold queries.
 */
function resolveQueries(queries: string | GoldQuery[]): GoldQuery[] {
  if (typeof queries === 'string') {
    return loadGoldQueries(queries);
  }
  // Validate inline array
  return z.array(GoldQuerySchema).min(1).parse(queries);
}

/**
 * Run evaluation against gold queries.
 * Queries can be inline JSON array or a file path string.
 * Returns scoreboard, per-query details, and optional saved path.
 */
export async function handleEvalRun(
  params: {
    queries: string | GoldQuery[];
    collection?: string;
    version?: string;
    limit?: number;
    searchOverrides?: Record<string, number>;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  let goldQueries: GoldQuery[];
  try {
    goldQueries = resolveQueries(params.queries);
  } catch (err) {
    return errorResult(
      `Invalid queries: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const mergedSearch: SearchConfig = {
    ...config.search,
    ...(params.searchOverrides as Partial<SearchConfig>),
  };

  const result = await runEval({
    queries: goldQueries,
    searchConfig: mergedSearch,
    displayConfig: config.display,
    configName: 'default',
    collectionFilter: params.collection,
    queryVersion: params.version,
    limit: params.limit,
    queryFile: typeof params.queries === 'string' ? params.queries : 'inline',
  });

  return textResult({
    scoreboard: result.scoreboard,
    details: result.details,
    savedPath: result.savedPath,
  });
}

/**
 * Compare evaluation across search config overrides.
 * Returns array of scoreboards for side-by-side comparison.
 *
 * Only supports search-tuning mode (same DB, different config overrides).
 * Profile-based comparison (sandboxed DBs with ingestion) is CLI-only
 * because it requires long-running filesystem operations unsuitable for MCP.
 */
export async function handleEvalCompare(
  params: {
    queries: string | GoldQuery[];
    searchOverrides: Array<{ name: string; overrides: Record<string, number> }>;
    version?: string;
    limit?: number;
  },
  config: RagrefConfig,
): Promise<CallToolResult> {
  let goldQueries: GoldQuery[];
  try {
    goldQueries = resolveQueries(params.queries);
  } catch (err) {
    return errorResult(
      `Invalid queries: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (params.searchOverrides.length === 0) {
    return errorResult('searchOverrides must contain at least one config variant.');
  }

  const typedOverrides = params.searchOverrides.map((o) => ({
    name: o.name,
    overrides: o.overrides as Partial<SearchConfig>,
  }));

  const result = await runCompare({
    queries: goldQueries,
    config,
    searchOverrides: typedOverrides,
    limit: params.limit,
    queryVersion: params.version,
    queryFile: typeof params.queries === 'string' ? params.queries : 'inline',
  });

  return textResult(result.scoreboards);
}

/**
 * Load a saved eval result and return formatted scoreboard text.
 */
export async function handleEvalReport(
  params: { resultFile: string },
): Promise<CallToolResult> {
  let result;
  try {
    result = loadResult(params.resultFile);
  } catch (err) {
    return errorResult(
      `Failed to load result file: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const formatted = formatScoreboard(result.scoreboard);
  return {
    content: [{ type: 'text', text: formatted }],
  };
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

/**
 * Register CRUD tools on the MCP server.
 */
export function registerCrudTools(server: McpServer, config: RagrefConfig): void {
  server.tool(
    'ref_add',
    'Create a new quick reference (curated knowledge). Returns the created ref entity with its ID.',
    {
      title: z.string().describe('Short descriptive title for the reference'),
      content: z.string().describe('The reference content (knowledge, tip, pattern, etc.)'),
      confidence: ConfidenceLevelSchema.optional().describe('Confidence level (default: medium)'),
      source: SourceTypeSchema.optional().describe('How this knowledge was obtained (default: inferred)'),
      tags: z.array(z.string()).optional().describe('Tags for categorization and filtering'),
      version: z.union([z.string(), z.array(z.string())]).optional().describe('Version(s) this ref applies to'),
      versionScheme: z.string().optional().describe('Version scheme (default: semver)'),
    },
    async (params) => handleRefAdd(params),
  );

  server.tool(
    'ref_search',
    'Search for quick references (curated knowledge) only. Returns scored results combining semantic similarity and keyword matching.',
    {
      query: z.string().describe('The search query'),
      tags: z.array(z.string()).optional().describe('Filter to refs with any of these tags'),
      version: z.string().optional().describe('Boost results matching this version (semver)'),
      limit: z.number().optional().describe('Max results to return (default: 10)'),
    },
    async (params) => handleRefSearch(params, config),
  );

  server.tool(
    'example_add',
    'Create a new code example. Returns the created example entity with its ID.',
    {
      title: z.string().describe('Short descriptive title for the example'),
      content: z.string().describe('The example code or content'),
      language: z.string().optional().describe('Programming language (default: typescript)'),
      context: z.string().optional().describe('Explanation of when/why to use this example'),
      tags: z.array(z.string()).optional().describe('Tags for categorization and filtering'),
      version: z.union([z.string(), z.array(z.string())]).optional().describe('Version(s) this example applies to'),
      versionScheme: z.string().optional().describe('Version scheme (default: semver)'),
    },
    async (params) => handleExampleAdd(params),
  );

  server.tool(
    'example_search',
    'Search for code examples only. Returns scored results combining semantic similarity and keyword matching.',
    {
      query: z.string().describe('The search query'),
      tags: z.array(z.string()).optional().describe('Filter to examples with any of these tags'),
      version: z.string().optional().describe('Boost results matching this version (semver)'),
      limit: z.number().optional().describe('Max results to return (default: 10)'),
    },
    async (params) => handleExampleSearch(params, config),
  );

  server.tool(
    'ingest_file',
    'Ingest a file into the knowledge base. Converts, chunks, and embeds the file for search. Returns documentId, chunkCount, and skipped status.',
    {
      filePath: z.string().describe('Absolute path to the file to ingest'),
      collectionName: z.string().describe('Collection to ingest into'),
      docsDir: z.string().optional().describe('Base docs directory (default: dirname of filePath)'),
      tags: z.array(z.string()).optional().describe('Tags to apply to the ingested document'),
      version: z.union([z.string(), z.array(z.string())]).optional().describe('Version(s) to associate with the document'),
      versionScheme: z.string().optional().describe('Version scheme (default: semver)'),
      formatOverride: z.string().optional().describe('Override auto-detected format (html, pdf, markdown, text)'),
    },
    async (params) => handleIngestFile(params, config),
  );

  server.tool(
    'graph_link',
    'Create a graph edge between two entities. Infers entity types from ID prefixes. Returns the created edge.',
    {
      fromId: z.string().describe('Source entity ID (e.g., DOC01JM..., REF01JM..., EXP01JM...)'),
      toId: z.string().describe('Target entity ID'),
      relation: RelationTypeSchema.describe('The relationship type between the entities'),
    },
    async (params) => handleGraphLink(params),
  );
}

/**
 * Register eval tools on the MCP server.
 */
export function registerEvalTools(server: McpServer, config: RagrefConfig): void {
  server.tool(
    'eval_run',
    'Run evaluation against gold queries to measure search quality. Returns a scoreboard with Recall@K and MRR metrics, plus per-query details.',
    {
      queries: z.union([
        z.string().describe('Path to a gold queries JSON file'),
        z.array(GoldQuerySchema).min(1).describe('Inline array of gold query objects'),
      ]).describe('Gold queries — either a file path or inline JSON array'),
      collection: z.string().optional().describe('Filter to a specific collection'),
      version: z.string().optional().describe('Filter/score by version'),
      limit: z.number().optional().describe('Max results per query'),
      searchOverrides: z.record(z.string(), z.number()).optional().describe('Search config overrides as key-value pairs'),
    },
    async (params) => handleEvalRun(params, config),
  );

  server.tool(
    'eval_compare',
    'Compare evaluation across different search configurations. Runs the same gold queries under each config variant and returns side-by-side scoreboards.',
    {
      queries: z.union([
        z.string().describe('Path to a gold queries JSON file'),
        z.array(GoldQuerySchema).min(1).describe('Inline array of gold query objects'),
      ]).describe('Gold queries — either a file path or inline JSON array'),
      searchOverrides: z.array(z.object({
        name: z.string().describe('Name for this config variant'),
        overrides: z.record(z.string(), z.number()).describe('Search config overrides'),
      })).min(1).describe('Array of named search config variants to compare'),
      version: z.string().optional().describe('Filter/score by version'),
      limit: z.number().optional().describe('Max results per query'),
    },
    async (params) => handleEvalCompare(params, config),
  );

  server.tool(
    'eval_report',
    'Load and display a saved evaluation result. Returns the formatted scoreboard as human-readable text.',
    {
      resultFile: z.string().describe('Absolute path to a saved eval result JSON file'),
    },
    async (params) => handleEvalReport(params),
  );
}
