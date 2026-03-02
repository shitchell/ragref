// src/core/ingest/pipeline.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { glob as globby } from 'glob';
import { getDatabase } from '../db/connection.js';
import { generateDocId, generateChunkId, type DocId } from '../../types/ids.js';
import { detectFormat, createConverter } from '../../providers/converters/index.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';
import { chunkDocument } from './chunking.js';
import { extractAndStoreLinks, resolveAnchors } from './links.js';
import type { Profile } from '../../config/schema.js';

export interface IngestFileOptions {
  filePath: string;
  collectionName: string;
  docsDir: string;
  profile: Profile;
  tags?: string[];
  version?: string | string[];
  versionScheme?: string;
  metadata?: Record<string, unknown>;
  formatOverride?: string;
  generateSummaries?: boolean;
}

export interface IngestFileResult {
  documentId: DocId;
  chunkCount: number;
  skipped: boolean;
}

export interface IngestDirectoryOptions {
  docsDir: string;
  collectionName: string;
  profile: Profile;
  glob?: string;
  tags?: string[];
  version?: string | string[];
  versionScheme?: string;
  metadata?: Record<string, unknown>;
  formatOverride?: string;
  generateSummaries?: boolean;
  prune?: boolean;
  dryRun?: boolean;
}

export interface IngestDirectoryResult {
  documentsIngested: number;
  documentsSkipped: number;
  totalChunks: number;
  errors: Array<{ filePath: string; error: string }>;
}

function computeFileHash(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Ensure a collection exists in the DB.
 */
function ensureCollection(
  collectionName: string,
  profileName: string | null,
  profileHash: string | null,
): void {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO collections (name, profile_name, profile_hash)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       profile_name = COALESCE(excluded.profile_name, collections.profile_name),
       profile_hash = COALESCE(excluded.profile_hash, collections.profile_hash)`,
  ).run(collectionName, profileName, profileHash);
}

/**
 * Ingest a single file into the knowledge base.
 */
export async function ingestFile(options: IngestFileOptions): Promise<IngestFileResult> {
  const db = getDatabase();
  const relativePath = path.relative(options.docsDir, options.filePath);
  const contentHash = computeFileHash(options.filePath);

  // Ensure collection exists (needed for FK constraint on documents table)
  ensureCollection(options.collectionName, null, null);

  // Check if already ingested with same hash
  const existing = db
    .prepare(
      'SELECT id, content_hash FROM documents WHERE collection_name = ? AND source_path = ?',
    )
    .get(options.collectionName, relativePath) as
    | { id: string; content_hash: string }
    | undefined;

  if (existing !== undefined && existing.content_hash === contentHash) {
    return { documentId: existing.id as DocId, chunkCount: 0, skipped: true };
  }

  // If exists but changed, delete old data first
  if (existing !== undefined) {
    db.prepare('DELETE FROM documents WHERE id = ?').run(existing.id);
  }

  // Detect format and convert
  const format = options.formatOverride ?? detectFormat(options.filePath);
  const converter = await createConverter(format);
  const converted = await converter.convert(options.filePath, {
    outputFormat: options.profile.conversion.output_format,
  });

  // Chunk
  const chunks = chunkDocument(converted.text, options.profile.chunking);

  // Embed
  const embeddingProvider = await createEmbeddingProvider(
    options.profile.embedding.provider,
  );
  const vectorStore = new SqliteVecStore(db);

  // Embed document-level
  const docEmbedding = await embeddingProvider.embed(converted.text.slice(0, 8000));

  // Embed chunks
  const chunkTexts = chunks.map((c) => c.content.slice(0, 8000));
  const chunkEmbeddings = await embeddingProvider.embedBatch(chunkTexts);

  // Store everything in a transaction
  const docId = generateDocId();
  const title = converted.title ?? path.basename(options.filePath, path.extname(options.filePath));
  const metadata = {
    ...converted.metadata,
    ...(options.metadata ?? {}),
  };

  const transaction = db.transaction(() => {
    // Insert document
    db.prepare(
      `INSERT INTO documents (id, collection_name, title, source_path, content, content_hash, format, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      docId,
      options.collectionName,
      title,
      relativePath,
      converted.text,
      contentHash,
      format,
      JSON.stringify(metadata),
    );

    // Insert tags
    if (options.tags !== undefined) {
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO document_tags (document_id, tag) VALUES (?, ?)',
      );
      for (const tag of options.tags) {
        insertTag.run(docId, tag);
      }
    }

    // Insert versions
    const versions = options.version !== undefined
      ? (Array.isArray(options.version) ? options.version : [options.version])
      : [];
    const scheme = options.versionScheme ?? 'semver';
    const insertVersion = db.prepare(
      'INSERT OR IGNORE INTO document_versions (document_id, version, version_scheme) VALUES (?, ?, ?)',
    );
    for (const v of versions) {
      insertVersion.run(docId, v, scheme);
    }

    // Insert chunks
    const insertChunk = db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, title, content, breadcrumb, start_line, end_line, token_count, sections, strategy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const chunk of chunks) {
      const chunkId = generateChunkId(docId, chunk.index);
      insertChunk.run(
        chunkId,
        docId,
        chunk.index,
        chunk.title,
        chunk.content,
        chunk.breadcrumb,
        chunk.startLine,
        chunk.endLine,
        chunk.tokenCount,
        JSON.stringify(chunk.sections),
        chunk.strategy,
      );
    }
  });
  transaction();

  // Store embeddings (outside transaction — vec0 doesn't participate in transactions)
  await vectorStore.upsert('document_embeddings', 'document_id', docId, docEmbedding);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const embedding = chunkEmbeddings[i];
    if (chunk !== undefined && embedding !== undefined) {
      const chunkId = generateChunkId(docId, chunk.index);
      await vectorStore.upsert('chunk_embeddings', 'chunk_id', chunkId, embedding);
    }
  }

  // Store extracted links as resource anchors (deferred resolution)
  if (converted.links.length > 0) {
    extractAndStoreLinks({
      entityId: docId,
      entityType: 'doc',
      collectionName: options.collectionName,
      links: converted.links,
    });
  }

  // Generate chunk summaries if requested via CLI flag or profile config
  if (
    options.generateSummaries === true ||
    options.profile.summaries.enabled === true
  ) {
    const { generateChunkSummaries } = await import('./summaries.js');
    await generateChunkSummaries({
      documentId: docId,
      summaryConfig: options.profile.summaries,
    });
  }

  return { documentId: docId, chunkCount: chunks.length, skipped: false };
}

/**
 * Ingest all matching files in a directory.
 */
export async function ingestDirectory(
  options: IngestDirectoryOptions,
): Promise<IngestDirectoryResult> {
  const pattern = options.glob ?? '**/*.{md,txt,html,htm,pdf}';
  const files = await globby(pattern, { cwd: options.docsDir, absolute: true });

  ensureCollection(options.collectionName, null, null);

  const result: IngestDirectoryResult = {
    documentsIngested: 0,
    documentsSkipped: 0,
    totalChunks: 0,
    errors: [],
  };

  for (const filePath of files.sort()) {
    try {
      const fileResult = await ingestFile({
        filePath,
        collectionName: options.collectionName,
        docsDir: options.docsDir,
        profile: options.profile,
        tags: options.tags,
        version: options.version,
        versionScheme: options.versionScheme,
        metadata: options.metadata,
        formatOverride: options.formatOverride,
        generateSummaries: options.generateSummaries,
      });

      if (fileResult.skipped) {
        result.documentsSkipped++;
      } else {
        result.documentsIngested++;
        result.totalChunks += fileResult.chunkCount;
      }
    } catch (err) {
      result.errors.push({
        filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Resolve any newly-resolvable links to edges
  resolveAnchors(options.collectionName);

  return result;
}
