// ragref — document ingestion + semantic retrieval engine

// Types
export * from './types/index.js';

// Config
export { loadConfig, resolveConfig, resolvePath, writeConfig } from './config/loader.js';
export { resolveProfile, hashProfile } from './config/profiles.js';
export type { RagrefConfig, Profile, SearchConfig, DisplayConfig, ChunkingConfig } from './config/schema.js';
export { DEFAULT_CONFIG } from './config/defaults.js';

// Database
export { createDatabase, getDatabase, closeDatabase } from './core/db/connection.js';

// Ingest
export { ingestFile, ingestDirectory } from './core/ingest/pipeline.js';
export { chunkDocument, detectStrategy } from './core/ingest/chunking.js';
export type { Chunk } from './core/ingest/chunking.js';

// Search
export { hybridSearch } from './core/search/hybrid.js';
export type { SearchResult, HybridSearchOptions, EntityTypeFilter } from './core/search/hybrid.js';
export { keywordScore } from './core/search/keyword.js';
export { distanceToScore, computeScore } from './core/search/scoring.js';
export { getPreview } from './core/search/preview.js';

// Entities (Phase 2)
export { createRef, getRef, listRefs, updateRef, deleteRef } from './core/entities/refs.js';
export type { RefEntity, CreateRefOptions, ListRefsOptions, UpdateRefOptions } from './core/entities/refs.js';
export { createExample, getExample, listExamples, updateExample, deleteExample } from './core/entities/examples.js';
export type { ExampleEntity, CreateExampleOptions, ListExamplesOptions, UpdateExampleOptions } from './core/entities/examples.js';

// Graph (Phase 2)
export { createEdge, deleteEdge, getEdgesFrom, getEdgesTo, getRelated } from './core/graph/edges.js';
export type { EdgeEntity, CreateEdgeOptions, RelatedEntity } from './core/graph/edges.js';

// Links (Phase 2)
export { extractAndStoreLinks, resolveAnchors } from './core/ingest/links.js';

// Version scoring (Phase 4)
export { classifyVersionRelation, computeVersionMultiplier, getStrategy, registerStrategy, listStrategies } from './core/search/version.js';
export type { VersionStrategy, VersionRelation, StoredVersion } from './core/search/version.js';

// Admin versions (Phase 4)
export { addVersion, removeVersion, listVersions, setVersionScheme } from './core/admin/versions.js';
export type { VersionRow, SetSchemeResult } from './core/admin/versions.js';

// Admin re-embed (Phase 4)
export { reEmbed } from './core/admin/re-embed.js';
export type { ReEmbedOptions, ReEmbedResult } from './core/admin/re-embed.js';

// Admin collections (Phase 4)
export { listCollections, getCollectionInfo, pruneCollection, detectProfileDrift } from './core/admin/collections.js';
export type { CollectionSummary, CollectionInfo, PruneResult, PruneOptions, DriftResult } from './core/admin/collections.js';

// Config utilities (Phase 4)
export { getConfigValue, formatConfigValue, listProfiles } from './cli/config.js';
export type { ProfileSummary } from './cli/config.js';

// Providers
export { createEmbeddingProvider } from './providers/embeddings/index.js';
export type { EmbeddingProvider } from './providers/embeddings/interface.js';
export type { VectorStore } from './providers/vector-store/interface.js';
export { SqliteVecStore } from './providers/vector-store/sqlite-vec.js';
export { detectFormat, createConverter } from './providers/converters/index.js';
export type { Converter, ConvertedDoc } from './providers/converters/interface.js';

// LLM Providers (Phase 3)
export { createLLMProvider } from './providers/llm/index.js';
export type { LLMProvider } from './providers/llm/interface.js';

// Summary generation (Phase 3)
export { generateChunkSummaries, computePromptHash } from './core/ingest/summaries.js';
export type { GenerateSummariesOptions, GenerateSummariesResult } from './core/ingest/summaries.js';
export { reSummarize } from './core/ingest/re-summarize.js';
export type { ReSummarizeOptions, ReSummarizeResult } from './core/ingest/re-summarize.js';

// MCP Server (Phase 5)
export { createRagrefMcpServer, SERVER_INSTRUCTIONS } from './mcp/server.js';
export { registerReadTools, registerCrudTools, registerEvalTools } from './mcp/tools.js';
export { registerResources } from './mcp/resources.js';
export { registerPrompts } from './mcp/prompts.js';

// MCP tool handlers
export {
  handleSearch, handleShow, handleRelated, handleCollections, handleStats,
  handleRefAdd, handleRefSearch, handleExampleAdd, handleExampleSearch,
  handleIngestFile, handleGraphLink,
  handleEvalRun, handleEvalCompare, handleEvalReport,
  lookupEntity,
} from './mcp/tools.js';
export type { LookupEntityResult } from './mcp/tools.js';

// MCP resource handlers
export { handleCollectionsList, handleCollectionDetail, handleEntityResource } from './mcp/resources.js';

// MCP prompt handlers
export { handleResearchPrompt, handleDocumentPatternPrompt, handleDocumentExamplePrompt } from './mcp/prompts.js';

// MCP HTTP transport
export { startHttpTransport } from './mcp/http.js';
export type { HttpTransportOptions, HttpTransportHandle } from './mcp/http.js';

// Eval (Phase 6)
export { loadGoldQueries, matchesKeywordGroup, isGoldResult, GoldQuerySchema } from './eval/queries.js';
export type { GoldQuery } from './eval/queries.js';
export { recallAtK, mrr, computeScoreboard, K_VALUES } from './eval/scorer.js';
export type { ScoredQueryResult, Scoreboard, TagBreakdown, KValue } from './eval/scorer.js';
export { runEval } from './eval/runner.js';
export type { RunEvalOptions, RunEvalResult } from './eval/runner.js';
export { runCompare } from './eval/compare.js';
export type { CompareOptions, CompareResult } from './eval/compare.js';
export { saveResult, loadResult, listResults } from './eval/results.js';
export type { EvalRunResult, QueryResultDetail } from './eval/results.js';
export { formatScoreboard, formatComparison } from './eval/report.js';
export { createSandbox, sandboxExists, swapToSandbox, getSandboxPath } from './eval/sandbox.js';
