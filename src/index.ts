// ragref — document ingestion + semantic retrieval engine

// Types
export * from './types/index.js';

// Config
export { loadConfig, resolveConfig, resolvePath } from './config/loader.js';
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

// Providers
export { createEmbeddingProvider } from './providers/embeddings/index.js';
export type { EmbeddingProvider } from './providers/embeddings/interface.js';
export type { VectorStore } from './providers/vector-store/interface.js';
export { SqliteVecStore } from './providers/vector-store/sqlite-vec.js';
export { detectFormat, createConverter } from './providers/converters/index.js';
export type { Converter, ConvertedDoc } from './providers/converters/interface.js';
