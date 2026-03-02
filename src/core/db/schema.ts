export const SCHEMA_VERSION = 2;

/**
 * Generate all DDL statements for the ragref database.
 * Parameterized by embedding dimensions for vec0 tables.
 */
export function getSchemaStatements(dimensions: number): string[] {
  return [
    // -- Meta table
    `CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,

    // -- Collections
    `CREATE TABLE IF NOT EXISTS collections (
      name TEXT PRIMARY KEY,
      description TEXT,
      profile_name TEXT,
      profile_hash TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`,

    // -- Documents
    `CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      collection_name TEXT NOT NULL REFERENCES collections(name),
      title TEXT NOT NULL,
      source_path TEXT NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      format TEXT NOT NULL,
      metadata TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )`,

    `CREATE TABLE IF NOT EXISTS document_tags (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (document_id, tag)
    )`,

    `CREATE TABLE IF NOT EXISTS document_versions (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (document_id, version)
    )`,

    // -- Chunks
    `CREATE TABLE IF NOT EXISTS chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      breadcrumb TEXT,
      start_line INTEGER,
      end_line INTEGER,
      token_count INTEGER,
      sections TEXT DEFAULT '[]',
      summary TEXT,
      summary_model TEXT,
      summary_prompt_hash TEXT,
      strategy TEXT NOT NULL,
      UNIQUE(document_id, chunk_index)
    )`,

    // -- Quick References
    `CREATE TABLE IF NOT EXISTS refs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      confidence TEXT NOT NULL DEFAULT 'medium',
      source TEXT NOT NULL DEFAULT 'inferred',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )`,

    `CREATE TABLE IF NOT EXISTS ref_tags (
      ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (ref_id, tag)
    )`,

    // -- Examples
    `CREATE TABLE IF NOT EXISTS examples (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'typescript',
      context TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    )`,

    `CREATE TABLE IF NOT EXISTS example_tags (
      example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (example_id, tag)
    )`,

    // -- Entity version tables (matching *_tags pattern)
    `CREATE TABLE IF NOT EXISTS ref_versions (
      ref_id TEXT NOT NULL REFERENCES refs(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (ref_id, version)
    )`,

    `CREATE TABLE IF NOT EXISTS example_versions (
      example_id TEXT NOT NULL REFERENCES examples(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      version_scheme TEXT NOT NULL DEFAULT 'semver',
      PRIMARY KEY (example_id, version)
    )`,

    // -- Unified graph edges
    `CREATE TABLE IF NOT EXISTS edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id TEXT NOT NULL,
      from_type TEXT NOT NULL,
      to_id TEXT NOT NULL,
      to_type TEXT NOT NULL,
      relation TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(from_id, from_type, to_id, to_type, relation)
    )`,

    // -- Link metadata
    `CREATE TABLE IF NOT EXISTS resource_anchors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id TEXT NOT NULL,
      from_type TEXT NOT NULL,
      edge_id INTEGER REFERENCES edges(id) ON DELETE SET NULL,
      to_path TEXT NOT NULL,
      to_fragment TEXT,
      link_text TEXT,
      UNIQUE(from_id, to_path, to_fragment)
    )`,

    // -- Indexes
    `CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents(collection_name)`,
    `CREATE INDEX IF NOT EXISTS idx_documents_content_hash ON documents(content_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id)`,
    `CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id, from_type)`,
    `CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id, to_type)`,
    `CREATE INDEX IF NOT EXISTS idx_anchors_edge ON resource_anchors(edge_id)`,

    // -- Vector tables (sqlite-vec)
    `CREATE VIRTUAL TABLE IF NOT EXISTS document_embeddings USING vec0(
      document_id TEXT PRIMARY KEY,
      embedding FLOAT[${dimensions}]
    )`,

    `CREATE VIRTUAL TABLE IF NOT EXISTS chunk_embeddings USING vec0(
      chunk_id TEXT PRIMARY KEY,
      embedding FLOAT[${dimensions}]
    )`,

    `CREATE VIRTUAL TABLE IF NOT EXISTS ref_embeddings USING vec0(
      ref_id TEXT PRIMARY KEY,
      embedding FLOAT[${dimensions}]
    )`,

    `CREATE VIRTUAL TABLE IF NOT EXISTS example_embeddings USING vec0(
      example_id TEXT PRIMARY KEY,
      embedding FLOAT[${dimensions}]
    )`,
  ];
}
