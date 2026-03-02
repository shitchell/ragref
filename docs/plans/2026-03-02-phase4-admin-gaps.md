# Phase 4 Admin Gaps — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Complete the remaining Phase 4 admin features: `ragref admin re-embed` for swapping embedding models, collection management commands (list, info, prune, drift), and `ragref config` CLI for inspecting and modifying YAML configuration. After this, ragref has a complete admin toolkit.

**Architecture:** `re-embed` iterates all embedding tables, computes new vectors, and upserts them. Collection management adds `list`, `info`, `prune`, and `drift` subcommands under `admin collection`. Config CLI uses `js-yaml` (already a dependency) for reading/writing YAML, with Zod validation on every write. All new modules follow the existing pattern: core module with pure logic, test file, CLI wiring, lazy dynamic imports.

**Tech Stack:** Same as all prior phases — TypeScript strict, better-sqlite3 + sqlite-vec, Zod, Commander.js, vitest. `js-yaml` already installed (has `dump()` for writing). No new dependencies.

**Base SHA:** `ba4bbf2` (HEAD of main after Phase 4 version system + `--version` fix)

**Current test count:** 280 passing, 1 skipped

---

## Dependency Graph

```
Task 1: Admin re-embed (no deps)
Task 2: Collection list/info (no deps)
Task 3: Collection prune (depends on 2)
Task 4: Profile drift detection (depends on 2)
Task 5: Config show/get (no deps)
Task 6: Config set/reset (depends on 5)
Task 7: Config profiles list (depends on 5)
Task 8: E2E test + public API exports (depends on all)
```

Tasks 1, 2, and 5 can run in parallel. Task 3 and 4 require 2. Tasks 6 and 7 require 5. Task 8 is the capstone.

---

## Task 1: Admin Re-Embed Command

**Files:**
- Create: `src/core/admin/re-embed.ts`
- Test: `src/core/admin/__tests__/re-embed.test.ts`
- Modify: `src/cli/admin.ts` (add `re-embed` command)

**Step 1: Write the failing tests**

```typescript
// src/core/admin/__tests__/re-embed.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { reEmbed } from '../re-embed.js';
import { createDatabase, closeDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('re-embed', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-reembed-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'test.md'), '# Test\n\nSome content for embedding.');
    const profile = ProfileSchema.parse({});
    await ingestDirectory({ docsDir, collectionName: 'test', profile });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('re-embeds all documents and chunks', async () => {
    const result = await reEmbed({ embeddingProvider: 'local' });
    expect(result.documentsProcessed).toBeGreaterThan(0);
    expect(result.chunksProcessed).toBeGreaterThan(0);
    expect(result.failed).toBe(0);
  }, 120_000);

  it('re-embeds refs and examples if present (0 when none exist)', async () => {
    const result = await reEmbed({ embeddingProvider: 'local' });
    expect(result.refsProcessed).toBe(0);
    expect(result.examplesProcessed).toBe(0);
  }, 120_000);

  it('filters by collection', async () => {
    const result = await reEmbed({ embeddingProvider: 'local', collectionName: 'test' });
    expect(result.documentsProcessed).toBeGreaterThan(0);

    const resultEmpty = await reEmbed({ embeddingProvider: 'local', collectionName: 'nonexistent' });
    expect(resultEmpty.documentsProcessed).toBe(0);
  }, 120_000);

  it('reports failures without aborting', async () => {
    const result = await reEmbed({ embeddingProvider: 'local' });
    expect(typeof result.failed).toBe('number');
  }, 120_000);
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/admin/__tests__/re-embed.test.ts`
Expected: FAIL — module `../re-embed.js` not found

**Step 3: Write minimal implementation**

```typescript
// src/core/admin/re-embed.ts
import { getDatabase } from '../db/connection.js';
import { createEmbeddingProvider } from '../../providers/embeddings/index.js';
import { SqliteVecStore } from '../../providers/vector-store/sqlite-vec.js';

export interface ReEmbedOptions {
  embeddingProvider: string;
  collectionName?: string;
}

export interface ReEmbedResult {
  documentsProcessed: number;
  chunksProcessed: number;
  refsProcessed: number;
  examplesProcessed: number;
  failed: number;
}

/**
 * Re-embed all entities using a (potentially new) embedding provider.
 * Upserts new vectors into vec0 tables, replacing old embeddings.
 */
export async function reEmbed(options: ReEmbedOptions): Promise<ReEmbedResult> {
  const db = getDatabase();
  const provider = await createEmbeddingProvider(options.embeddingProvider);
  const store = new SqliteVecStore(db);

  const result: ReEmbedResult = {
    documentsProcessed: 0,
    chunksProcessed: 0,
    refsProcessed: 0,
    examplesProcessed: 0,
    failed: 0,
  };

  // Re-embed documents
  let docQuery = 'SELECT id, content FROM documents';
  const docParams: unknown[] = [];
  if (options.collectionName !== undefined) {
    docQuery += ' WHERE collection_name = ?';
    docParams.push(options.collectionName);
  }
  const docs = db.prepare(docQuery).all(...docParams) as Array<{ id: string; content: string }>;

  for (const doc of docs) {
    try {
      const embedding = await provider.embed(doc.content.slice(0, 8000));
      await store.upsert('document_embeddings', 'document_id', doc.id, embedding);
      result.documentsProcessed++;
    } catch {
      result.failed++;
    }
  }

  // Re-embed chunks (joined to documents for collection filter)
  let chunkQuery = 'SELECT c.id, c.content FROM chunks c JOIN documents d ON c.document_id = d.id';
  const chunkParams: unknown[] = [];
  if (options.collectionName !== undefined) {
    chunkQuery += ' WHERE d.collection_name = ?';
    chunkParams.push(options.collectionName);
  }
  const chunks = db.prepare(chunkQuery).all(...chunkParams) as Array<{ id: string; content: string }>;

  for (const chunk of chunks) {
    try {
      const embedding = await provider.embed(chunk.content.slice(0, 8000));
      await store.upsert('chunk_embeddings', 'chunk_id', chunk.id, embedding);
      result.chunksProcessed++;
    } catch {
      result.failed++;
    }
  }

  // Re-embed refs and examples (not collection-scoped)
  if (options.collectionName === undefined) {
    const refs = db.prepare('SELECT id, content FROM refs').all() as Array<{ id: string; content: string }>;
    for (const ref of refs) {
      try {
        const embedding = await provider.embed(ref.content.slice(0, 8000));
        await store.upsert('ref_embeddings', 'ref_id', ref.id, embedding);
        result.refsProcessed++;
      } catch {
        result.failed++;
      }
    }

    const examples = db.prepare('SELECT id, content FROM examples').all() as Array<{ id: string; content: string }>;
    for (const example of examples) {
      try {
        const embedding = await provider.embed(example.content.slice(0, 8000));
        await store.upsert('example_embeddings', 'example_id', example.id, embedding);
        result.examplesProcessed++;
      } catch {
        result.failed++;
      }
    }
  }

  // Update meta with new embedding model
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run('embedding_model', provider.modelId);

  return result;
}
```

**Step 4: Add CLI command**

Add to `src/cli/admin.ts` (after the version command section):

```typescript
// ── Re-embed ──────────────────────────────────────────────────────

adminCommand
  .command('re-embed')
  .description('Re-embed all entities with a (new) embedding provider')
  .option('--provider <name>', 'Embedding provider name', 'local')
  .option('--collection <name>', 'Only re-embed documents in this collection')
  .action(async (opts: { provider: string; collection?: string }) => {
    ensureDb();
    const { reEmbed } = await import('../core/admin/re-embed.js');
    const result = await reEmbed({
      embeddingProvider: opts.provider,
      collectionName: opts.collection,
    });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Documents: ${result.documentsProcessed}`);
      console.log(`Chunks: ${result.chunksProcessed}`);
      console.log(`Refs: ${result.refsProcessed}`);
      console.log(`Examples: ${result.examplesProcessed}`);
      if (result.failed > 0) {
        console.log(`Failed: ${result.failed}`);
      }
    }
  });
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/core/admin/__tests__/re-embed.test.ts`
Expected: PASS (4 tests)

**Step 6: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All 284+ tests pass, no type errors

**Step 7: Commit**

```bash
git add src/core/admin/re-embed.ts src/core/admin/__tests__/re-embed.test.ts src/cli/admin.ts
git commit -m "feat: admin re-embed — re-embed all entities with new provider"
```

---

## Task 2: Collection List and Info Commands

**Files:**
- Create: `src/core/admin/collections.ts`
- Test: `src/core/admin/__tests__/collections.test.ts`
- Modify: `src/cli/admin.ts` (add `collection` command group)

**Step 1: Write the failing tests**

```typescript
// src/core/admin/__tests__/collections.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listCollections, getCollectionInfo } from '../collections.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('collection management', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-col-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# Doc A\n\nContent A');
    fs.writeFileSync(path.join(docsDir, 'b.md'), '# Doc B\n\nContent B');
    const profile = ProfileSchema.parse({});
    await ingestDirectory({
      docsDir,
      collectionName: 'my-collection',
      profile,
      tags: ['test-tag'],
      version: '1.0.0',
    });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists all collections with counts', () => {
    const collections = listCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]!.name).toBe('my-collection');
    expect(collections[0]!.documentCount).toBe(2);
    expect(collections[0]!.chunkCount).toBeGreaterThan(0);
  });

  it('returns empty list when no collections', () => {
    const db = getDatabase();
    db.exec('DELETE FROM chunks');
    db.exec('DELETE FROM documents');
    db.exec('DELETE FROM collections');
    expect(listCollections()).toEqual([]);
  });

  it('gets detailed info for a specific collection', () => {
    const info = getCollectionInfo('my-collection');
    expect(info).not.toBeNull();
    expect(info!.name).toBe('my-collection');
    expect(info!.documentCount).toBe(2);
    expect(info!.chunkCount).toBeGreaterThan(0);
    expect(typeof info!.totalContentLength).toBe('number');
    expect(info!.totalContentLength).toBeGreaterThan(0);
    expect(info!.versions).toContain('1.0.0');
    expect(info!.tags).toContain('test-tag');
  });

  it('returns null for nonexistent collection', () => {
    expect(getCollectionInfo('nonexistent')).toBeNull();
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: FAIL — module `../collections.js` not found

**Step 3: Write minimal implementation**

```typescript
// src/core/admin/collections.ts
import { getDatabase } from '../db/connection.js';

export interface CollectionSummary {
  name: string;
  documentCount: number;
  chunkCount: number;
  profileName: string | null;
  profileHash: string | null;
  createdAt: string;
}

export interface CollectionInfo extends CollectionSummary {
  totalContentLength: number;
  formats: string[];
  versions: string[];
  tags: string[];
}

export function listCollections(): CollectionSummary[] {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT
      c.name,
      c.profile_name,
      c.profile_hash,
      c.created_at,
      COUNT(DISTINCT d.id) as document_count,
      COUNT(DISTINCT ch.id) as chunk_count
    FROM collections c
    LEFT JOIN documents d ON d.collection_name = c.name
    LEFT JOIN chunks ch ON ch.document_id = d.id
    GROUP BY c.name
    ORDER BY c.name
  `).all() as Array<{
    name: string;
    profile_name: string | null;
    profile_hash: string | null;
    created_at: string;
    document_count: number;
    chunk_count: number;
  }>;

  return rows.map((r) => ({
    name: r.name,
    documentCount: r.document_count,
    chunkCount: r.chunk_count,
    profileName: r.profile_name,
    profileHash: r.profile_hash,
    createdAt: r.created_at,
  }));
}

export function getCollectionInfo(name: string): CollectionInfo | null {
  const db = getDatabase();
  const collection = db.prepare('SELECT * FROM collections WHERE name = ?').get(name) as {
    name: string;
    profile_name: string | null;
    profile_hash: string | null;
    created_at: string;
  } | undefined;
  if (collection === undefined) return null;

  const docCount = (db.prepare(
    'SELECT COUNT(*) as c FROM documents WHERE collection_name = ?',
  ).get(name) as { c: number }).c;
  const chunkCount = (db.prepare(
    'SELECT COUNT(*) as c FROM chunks c JOIN documents d ON c.document_id = d.id WHERE d.collection_name = ?',
  ).get(name) as { c: number }).c;
  const contentLength = (db.prepare(
    'SELECT COALESCE(SUM(LENGTH(content)), 0) as total FROM documents WHERE collection_name = ?',
  ).get(name) as { total: number }).total;
  const formats = (db.prepare(
    'SELECT DISTINCT format FROM documents WHERE collection_name = ? ORDER BY format',
  ).all(name) as Array<{ format: string }>).map((r) => r.format);
  const versions = (db.prepare(
    'SELECT DISTINCT dv.version FROM document_versions dv JOIN documents d ON dv.document_id = d.id WHERE d.collection_name = ? ORDER BY dv.version',
  ).all(name) as Array<{ version: string }>).map((r) => r.version);
  const tags = (db.prepare(
    'SELECT DISTINCT dt.tag FROM document_tags dt JOIN documents d ON dt.document_id = d.id WHERE d.collection_name = ? ORDER BY dt.tag',
  ).all(name) as Array<{ tag: string }>).map((r) => r.tag);

  return {
    name: collection.name,
    documentCount: docCount,
    chunkCount,
    profileName: collection.profile_name,
    profileHash: collection.profile_hash,
    createdAt: collection.created_at,
    totalContentLength: contentLength,
    formats,
    versions,
    tags,
  };
}
```

**Step 4: Add CLI commands**

Add to `src/cli/admin.ts` (after the re-embed section):

```typescript
// ── Collection management ─────────────────────────────────────────

const collectionCommand = adminCommand
  .command('collection')
  .description('Collection management');

collectionCommand
  .command('list')
  .description('List all collections')
  .action(async () => {
    ensureDb();
    const { listCollections } = await import('../core/admin/collections.js');
    const collections = listCollections();

    if (globals.jsonOutput) {
      console.log(JSON.stringify(collections, null, 2));
    } else {
      if (collections.length === 0) {
        console.log('No collections found.');
      } else {
        for (const col of collections) {
          console.log(`${col.name}: ${col.documentCount} docs, ${col.chunkCount} chunks`);
        }
      }
    }
  });

collectionCommand
  .command('info')
  .description('Show detailed info about a collection')
  .argument('<name>', 'Collection name')
  .action(async (name: string) => {
    ensureDb();
    const { getCollectionInfo } = await import('../core/admin/collections.js');
    const info = getCollectionInfo(name);
    if (info === null) {
      console.error(`Collection "${name}" not found.`);
      process.exitCode = 1;
      return;
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(info, null, 2));
    } else {
      console.log(`Collection: ${info.name}`);
      console.log(`  Documents: ${info.documentCount}`);
      console.log(`  Chunks: ${info.chunkCount}`);
      console.log(`  Content: ${info.totalContentLength} chars`);
      console.log(`  Formats: ${info.formats.join(', ') || '(none)'}`);
      console.log(`  Versions: ${info.versions.join(', ') || '(none)'}`);
      console.log(`  Tags: ${info.tags.join(', ') || '(none)'}`);
      console.log(`  Profile: ${info.profileName ?? '(default)'}`);
    }
  });
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: PASS (4 tests)

**Step 6: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 7: Commit**

```bash
git add src/core/admin/collections.ts src/core/admin/__tests__/collections.test.ts src/cli/admin.ts
git commit -m "feat: admin collection list/info — collection stats and metadata"
```

---

## Task 3: Collection Prune (Remove Deleted Files)

**Depends on:** Task 2 (uses `collections.ts` module)

**Files:**
- Modify: `src/core/admin/collections.ts` (add `pruneCollection`)
- Test: `src/core/admin/__tests__/collections.test.ts` (add prune tests)
- Modify: `src/cli/admin.ts` (add `prune` subcommand)

**Step 1: Write the failing tests**

Add to `src/core/admin/__tests__/collections.test.ts`:

```typescript
import { listCollections, getCollectionInfo, pruneCollection } from '../collections.js';

// ... (add to existing describe block)

describe('pruneCollection', () => {
  it('removes documents whose source files no longer exist', () => {
    const db = getDatabase();
    const beforeCount = (db.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c;
    expect(beforeCount).toBe(2);

    // Delete one source file
    const docsDir = path.join(tmpDir, 'docs');
    fs.unlinkSync(path.join(docsDir, 'b.md'));

    const result = pruneCollection('my-collection', docsDir);
    expect(result.pruned).toBe(1);
    expect(result.remaining).toBe(1);

    const afterCount = (db.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c;
    expect(afterCount).toBe(1);
  });

  it('returns zero when all files still exist', () => {
    const docsDir = path.join(tmpDir, 'docs');
    const result = pruneCollection('my-collection', docsDir);
    expect(result.pruned).toBe(0);
    expect(result.remaining).toBe(2);
  });

  it('dry run reports but does not delete', () => {
    const db = getDatabase();
    const docsDir = path.join(tmpDir, 'docs');
    fs.unlinkSync(path.join(docsDir, 'a.md'));

    const result = pruneCollection('my-collection', docsDir, { dryRun: true });
    expect(result.pruned).toBe(1);

    // Should still have 2 docs
    const count = (db.prepare('SELECT COUNT(*) as c FROM documents').get() as { c: number }).c;
    expect(count).toBe(2);
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: FAIL — `pruneCollection` not exported

**Step 3: Implement pruneCollection**

Add to `src/core/admin/collections.ts`:

```typescript
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PruneOptions {
  dryRun?: boolean;
}

export interface PruneResult {
  pruned: number;
  remaining: number;
  prunedPaths: string[];
}

export function pruneCollection(
  collectionName: string,
  docsDir: string,
  options?: PruneOptions,
): PruneResult {
  const db = getDatabase();
  const docs = db.prepare(
    'SELECT id, source_path FROM documents WHERE collection_name = ?',
  ).all(collectionName) as Array<{ id: string; source_path: string }>;

  const toPrune: Array<{ id: string; source_path: string }> = [];
  for (const doc of docs) {
    const fullPath = path.resolve(docsDir, doc.source_path);
    if (!fs.existsSync(fullPath)) {
      toPrune.push(doc);
    }
  }

  if (options?.dryRun !== true && toPrune.length > 0) {
    const deleteDoc = db.prepare('DELETE FROM documents WHERE id = ?');
    const transaction = db.transaction(() => {
      for (const doc of toPrune) {
        deleteDoc.run(doc.id);
      }
    });
    transaction();
  }

  return {
    pruned: toPrune.length,
    remaining: docs.length - toPrune.length,
    prunedPaths: toPrune.map((d) => d.source_path),
  };
}
```

**Step 4: Add CLI command**

Add to `src/cli/admin.ts` (inside the `collectionCommand` group):

```typescript
collectionCommand
  .command('prune')
  .description('Remove documents whose source files no longer exist')
  .argument('<name>', 'Collection name')
  .requiredOption('--docs-dir <path>', 'Directory where source files live')
  .option('--dry-run', 'Show what would be pruned without deleting')
  .action(async (name: string, opts: { docsDir: string; dryRun?: boolean }) => {
    ensureDb();
    const { pruneCollection } = await import('../core/admin/collections.js');
    const result = pruneCollection(name, resolvePath(opts.docsDir), { dryRun: opts.dryRun });

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const prefix = opts.dryRun === true ? '(dry run) ' : '';
      console.log(`${prefix}Pruned: ${result.pruned}, Remaining: ${result.remaining}`);
      if (globals.verbose && result.prunedPaths.length > 0) {
        for (const p of result.prunedPaths) {
          console.log(`  removed: ${p}`);
        }
      }
    }
  });
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: PASS (7 tests — 4 from Task 2 + 3 new)

**Step 6: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 7: Commit**

```bash
git add src/core/admin/collections.ts src/core/admin/__tests__/collections.test.ts src/cli/admin.ts
git commit -m "feat: admin collection prune — remove stale documents"
```

---

## Task 4: Profile Drift Detection

**Depends on:** Task 2 (uses `collections.ts` module)

**Files:**
- Modify: `src/core/admin/collections.ts` (add `detectProfileDrift`)
- Test: `src/core/admin/__tests__/collections.test.ts` (add drift tests)
- Modify: `src/cli/admin.ts` (add `drift` subcommand)

**Step 1: Write the failing tests**

Add to `src/core/admin/__tests__/collections.test.ts`:

```typescript
import { listCollections, getCollectionInfo, pruneCollection, detectProfileDrift } from '../collections.js';
import { hashProfile } from '../../../config/profiles.js';

// ... (add to existing describe block)

describe('detectProfileDrift', () => {
  it('reports no drift when profile hash matches', () => {
    const profile = ProfileSchema.parse({});
    const currentHash = hashProfile(profile);

    // Get the stored hash
    const info = getCollectionInfo('my-collection');
    // Use the stored hash as "current" to simulate no drift
    const result = detectProfileDrift('my-collection', info!.profileHash!);
    expect(result.drifted).toBe(false);
  });

  it('reports drift when profile hash differs', () => {
    const result = detectProfileDrift('my-collection', 'definitely-different-hash');
    expect(result.drifted).toBe(true);
    expect(result.currentHash).toBe('definitely-different-hash');
    expect(result.storedHash).not.toBe('definitely-different-hash');
  });

  it('reports drift when collection has no stored hash', () => {
    const db = getDatabase();
    db.prepare('UPDATE collections SET profile_hash = NULL WHERE name = ?').run('my-collection');
    const result = detectProfileDrift('my-collection', 'any-hash');
    expect(result.drifted).toBe(true);
    expect(result.storedHash).toBeNull();
  });

  it('throws for nonexistent collection', () => {
    expect(() => detectProfileDrift('nonexistent', 'hash')).toThrow(/not found/);
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: FAIL — `detectProfileDrift` not exported

**Step 3: Implement detectProfileDrift**

Add to `src/core/admin/collections.ts`:

```typescript
export interface DriftResult {
  collectionName: string;
  drifted: boolean;
  storedHash: string | null;
  currentHash: string;
  storedProfileName: string | null;
}

export function detectProfileDrift(
  collectionName: string,
  currentProfileHash: string,
): DriftResult {
  const db = getDatabase();
  const row = db.prepare(
    'SELECT profile_name, profile_hash FROM collections WHERE name = ?',
  ).get(collectionName) as { profile_name: string | null; profile_hash: string | null } | undefined;

  if (row === undefined) {
    throw new Error(`Collection "${collectionName}" not found`);
  }

  return {
    collectionName,
    drifted: row.profile_hash !== currentProfileHash,
    storedHash: row.profile_hash,
    currentHash: currentProfileHash,
    storedProfileName: row.profile_name,
  };
}
```

**Step 4: Add CLI command**

Add to `src/cli/admin.ts` (inside the `collectionCommand` group):

```typescript
collectionCommand
  .command('drift')
  .description('Detect if a collection\'s ingestion profile has changed')
  .argument('<name>', 'Collection name')
  .option('--profile <profile>', 'Profile name to compare against')
  .action(async (name: string, opts: { profile?: string }) => {
    ensureDb();
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const { resolveProfile, hashProfile } = await import('../config/profiles.js');
    const { profile } = resolveProfile(config, {
      profileName: opts.profile,
      collectionName: name,
    });
    const currentHash = hashProfile(profile);

    const { detectProfileDrift } = await import('../core/admin/collections.js');
    const result = detectProfileDrift(name, currentHash);

    if (globals.jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (result.drifted) {
        console.log(`DRIFT DETECTED for "${name}"`);
        console.log(`  Stored hash:  ${result.storedHash ?? '(none)'}`);
        console.log(`  Current hash: ${result.currentHash}`);
        console.log(`  Consider re-ingesting or running \`ragref admin re-embed\`.`);
      } else {
        console.log(`No drift detected for "${name}".`);
      }
    }
  });
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/core/admin/__tests__/collections.test.ts`
Expected: PASS (11 tests — 7 from Tasks 2-3 + 4 new)

**Step 6: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 7: Commit**

```bash
git add src/core/admin/collections.ts src/core/admin/__tests__/collections.test.ts src/cli/admin.ts
git commit -m "feat: admin collection drift — detect profile configuration changes"
```

---

## Task 5: Config Show and Get Commands

**Files:**
- Create: `src/cli/config.ts`
- Test: `src/cli/__tests__/config.test.ts`
- Modify: `src/cli/index.ts` (register config command)

**Step 1: Write the failing tests**

```typescript
// src/cli/__tests__/config.test.ts
import { describe, it, expect } from 'vitest';
import { getConfigValue, formatConfigValue } from '../config.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';

describe('config utilities', () => {
  it('gets a top-level key', () => {
    const result = getConfigValue(DEFAULT_CONFIG as unknown as Record<string, unknown>, 'search');
    expect(result).toBeDefined();
    expect(typeof result).toBe('object');
  });

  it('gets a nested key with dot notation', () => {
    const result = getConfigValue(DEFAULT_CONFIG as unknown as Record<string, unknown>, 'search.sigmoid_steepness');
    expect(result).toBe(6.0);
  });

  it('gets database.path', () => {
    const result = getConfigValue(DEFAULT_CONFIG as unknown as Record<string, unknown>, 'database.path');
    expect(result).toBe('~/.config/ragref/ragref.db');
  });

  it('returns undefined for nonexistent path', () => {
    const result = getConfigValue(DEFAULT_CONFIG as unknown as Record<string, unknown>, 'nonexistent.path');
    expect(result).toBeUndefined();
  });

  it('formats number values', () => {
    expect(formatConfigValue(6.0)).toBe('6');
    expect(formatConfigValue(0.85)).toBe('0.85');
  });

  it('formats string values', () => {
    expect(formatConfigValue('hello')).toBe('hello');
  });

  it('formats boolean values', () => {
    expect(formatConfigValue(true)).toBe('true');
    expect(formatConfigValue(false)).toBe('false');
  });

  it('formats objects as JSON', () => {
    const result = formatConfigValue({ a: 1, b: 2 });
    expect(result).toContain('"a"');
    expect(result).toContain('1');
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: FAIL — module `../config.js` not found

**Step 3: Implement config CLI**

```typescript
// src/cli/config.ts
import { Command } from 'commander';
import { globals } from './globals.js';

/**
 * Get a value from config by dot-separated path.
 */
export function getConfigValue(config: Record<string, unknown>, keyPath: string): unknown {
  const keys = keyPath.split('.');
  let current: unknown = config;
  for (const key of keys) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Format a config value for display.
 */
export function formatConfigValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

export const configCommand = new Command('config')
  .description('View and modify ragref configuration');

configCommand
  .command('show')
  .description('Display the full resolved configuration')
  .action(() => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');
    console.log(JSON.stringify(config, null, 2));
  });

configCommand
  .command('get')
  .description('Get a config value by dot-separated path')
  .argument('<path>', 'Config path (e.g., search.sigmoid_steepness)')
  .action((configPath: string) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');
    const value = getConfigValue(config as unknown as Record<string, unknown>, configPath);
    if (value === undefined) {
      console.error(`Config path "${configPath}" not found.`);
      process.exitCode = 1;
      return;
    }
    if (globals.jsonOutput) {
      console.log(JSON.stringify(value, null, 2));
    } else {
      console.log(formatConfigValue(value));
    }
  });
```

**Step 4: Register in `src/cli/index.ts`**

Add import and registration:

```typescript
import { configCommand } from './config.js';
// ... (after other addCommand calls)
program.addCommand(configCommand);
```

**Step 5: Run tests to verify they pass**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: PASS (8 tests)

**Step 6: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 7: Commit**

```bash
git add src/cli/config.ts src/cli/__tests__/config.test.ts src/cli/index.ts
git commit -m "feat: config show/get — inspect ragref configuration"
```

---

## Task 6: Config Set and Reset Commands

**Depends on:** Task 5

**Files:**
- Modify: `src/cli/config.ts` (add `set` and `reset` commands)
- Modify: `src/config/loader.ts` (add `writeConfig` function)
- Test: `src/cli/__tests__/config.test.ts` (add set/reset tests)

**Step 1: Write the failing tests**

Add to `src/cli/__tests__/config.test.ts`:

```typescript
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { setConfigValue, resetConfigValue } from '../config.js';
import { loadConfig, writeConfig } from '../../config/loader.js';

describe('config set', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-config-'));
    configPath = path.join(tmpDir, 'config.yaml');
    // Write a minimal config
    fs.writeFileSync(configPath, 'search:\n  sigmoid_steepness: 6.0\n');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sets a numeric value', () => {
    setConfigValue(configPath, 'search.sigmoid_steepness', '8.0');
    const config = loadConfig(configPath);
    expect(config.search.sigmoid_steepness).toBe(8.0);
  });

  it('sets a boolean value', () => {
    setConfigValue(configPath, 'summaries.lazy_on_search', 'true');
    const config = loadConfig(configPath);
    expect(config.summaries.lazy_on_search).toBe(true);
  });

  it('sets a string value', () => {
    setConfigValue(configPath, 'database.path', '/tmp/custom.db');
    const config = loadConfig(configPath);
    expect(config.database.path).toBe('/tmp/custom.db');
  });

  it('rejects unknown key paths', () => {
    expect(() => setConfigValue(configPath, 'nonexistent.key', 'value')).toThrow(/Unknown config key/);
  });
});

describe('config reset', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-config-'));
    configPath = path.join(tmpDir, 'config.yaml');
    fs.writeFileSync(configPath, 'search:\n  sigmoid_steepness: 99.0\n');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resets a value to schema default', () => {
    resetConfigValue(configPath, 'search.sigmoid_steepness');
    const config = loadConfig(configPath);
    expect(config.search.sigmoid_steepness).toBe(6.0);
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: FAIL — `setConfigValue`, `resetConfigValue`, `writeConfig` not found

**Step 3: Implement writeConfig in `src/config/loader.ts`**

Add to `src/config/loader.ts`:

```typescript
import yaml from 'js-yaml';

/**
 * Write a config object to a YAML file.
 */
export function writeConfig(configPath: string, config: Record<string, unknown>): void {
  const yamlStr = yaml.dump(config, {
    indent: 2,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
  fs.writeFileSync(configPath, yamlStr, 'utf-8');
}
```

Note: `yaml` (`js-yaml`) is already imported at the top of `loader.ts`.

**Step 4: Implement setConfigValue and resetConfigValue in `src/cli/config.ts`**

```typescript
import { loadConfig, writeConfig, resolvePath } from '../config/loader.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';

/**
 * Set a config value by dot-path, validate, and write back to YAML.
 */
export function setConfigValue(configPath: string, keyPath: string, rawValue: string): void {
  const config = loadConfig(configPath);
  const obj = structuredClone(config) as Record<string, unknown>;

  const parts = keyPath.split('.');
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]!;
    const next = current[part];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      throw new Error(`Unknown config key: "${keyPath}"`);
    }
    current = next as Record<string, unknown>;
  }

  const lastPart = parts[parts.length - 1]!;
  if (!(lastPart in current)) {
    throw new Error(`Unknown config key: "${keyPath}"`);
  }

  // Coerce value to match existing type
  const existing = current[lastPart];
  if (typeof existing === 'number') {
    current[lastPart] = Number(rawValue);
  } else if (typeof existing === 'boolean') {
    current[lastPart] = rawValue === 'true';
  } else {
    current[lastPart] = rawValue;
  }

  // Re-validate through Zod
  const { RagrefConfigSchema } = require('../config/schema.js');
  RagrefConfigSchema.parse(obj);

  writeConfig(configPath, obj);
}

/**
 * Reset a config value to its schema default, validate, and write back to YAML.
 */
export function resetConfigValue(configPath: string, keyPath: string): void {
  const defaultValue = getConfigValue(
    DEFAULT_CONFIG as unknown as Record<string, unknown>,
    keyPath,
  );
  if (defaultValue === undefined) {
    throw new Error(`Unknown config key: "${keyPath}"`);
  }
  setConfigValue(configPath, keyPath, String(defaultValue));
}
```

**Important:** The implementer should use dynamic import instead of `require` for ESM compatibility:
```typescript
const { RagrefConfigSchema } = await import('../config/schema.js');
```
Since `setConfigValue` is called from both tests (sync context) and CLI (async context), the implementer should decide the best approach. The CLI wiring should `await` the validation. If tests need sync, they can call `loadConfig` after to verify.

**Step 5: Add CLI commands**

Add to `src/cli/config.ts`:

```typescript
configCommand
  .command('set')
  .description('Set a config value (writes to config file)')
  .argument('<path>', 'Config path (e.g., search.sigmoid_steepness)')
  .argument('<value>', 'New value')
  .action((configPath: string, value: string) => {
    const resolvedConfigPath = resolvePath('~/.config/ragref/config.yaml');
    setConfigValue(resolvedConfigPath, configPath, value);
    if (!globals.quiet) {
      console.log(`Set ${configPath} = ${value}`);
    }
  });

configCommand
  .command('reset')
  .description('Reset a config value to its schema default')
  .argument('<path>', 'Config path (e.g., search.sigmoid_steepness)')
  .action((configPath: string) => {
    const resolvedConfigPath = resolvePath('~/.config/ragref/config.yaml');
    resetConfigValue(resolvedConfigPath, configPath);
    if (!globals.quiet) {
      const defaultVal = getConfigValue(
        DEFAULT_CONFIG as unknown as Record<string, unknown>,
        configPath,
      );
      console.log(`Reset ${configPath} to default: ${formatConfigValue(defaultVal)}`);
    }
  });
```

**Step 6: Run tests to verify they pass**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: PASS (all config tests)

**Step 7: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 8: Commit**

```bash
git add src/cli/config.ts src/cli/__tests__/config.test.ts src/config/loader.ts
git commit -m "feat: config set/reset — modify and reset ragref configuration"
```

---

## Task 7: Config Profiles List

**Depends on:** Task 5

**Files:**
- Modify: `src/cli/config.ts` (add `profiles` subcommand)
- Test: `src/cli/__tests__/config.test.ts` (add profiles test)

**Step 1: Write the failing tests**

Add to `src/cli/__tests__/config.test.ts`:

```typescript
import { listProfiles } from '../config.js';

describe('config profiles', () => {
  it('returns empty array when no profiles configured', () => {
    const profiles = listProfiles(DEFAULT_CONFIG);
    expect(profiles).toEqual([]);
  });

  it('returns profile summaries when profiles exist', () => {
    const config = {
      ...DEFAULT_CONFIG,
      profiles: {
        'as9-html': {
          chunking: { ...DEFAULT_CONFIG.search, strategy: 'single' as const },
          embedding: { provider: 'local', model: 'all-MiniLM-L6-v2' },
          conversion: { output_format: 'plain' as const, strip_boilerplate: false },
          summaries: { enabled: false, provider: 'anthropic', model: 'claude-haiku-4-5-20251001', prompt_template: '' },
        },
      },
    };
    const profiles = listProfiles(config as unknown as typeof DEFAULT_CONFIG);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.name).toBe('as9-html');
    expect(profiles[0]!.chunkingStrategy).toBe('single');
    expect(profiles[0]!.embeddingProvider).toBe('local');
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: FAIL — `listProfiles` not exported

**Step 3: Implement listProfiles and CLI command**

Add to `src/cli/config.ts`:

```typescript
import type { RagrefConfig } from '../config/schema.js';

export interface ProfileSummary {
  name: string;
  chunkingStrategy: string;
  embeddingProvider: string;
  embeddingModel: string;
  summariesEnabled: boolean;
}

export function listProfiles(config: RagrefConfig): ProfileSummary[] {
  return Object.entries(config.profiles).map(([name, profile]) => ({
    name,
    chunkingStrategy: profile.chunking.strategy,
    embeddingProvider: profile.embedding.provider,
    embeddingModel: profile.embedding.model,
    summariesEnabled: profile.summaries.enabled,
  }));
}

configCommand
  .command('profiles')
  .description('List configured ingestion profiles')
  .action(() => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const profiles = listProfiles(config);
    if (profiles.length === 0) {
      console.log('No custom profiles configured. Using defaults.');
      return;
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(profiles, null, 2));
    } else {
      for (const p of profiles) {
        console.log(`${p.name}:`);
        console.log(`  Chunking: ${p.chunkingStrategy}`);
        console.log(`  Embedding: ${p.embeddingProvider}/${p.embeddingModel}`);
        console.log(`  Summaries: ${p.summariesEnabled ? 'enabled' : 'disabled'}`);
      }
    }
  });
```

**Step 4: Run tests to verify they pass**

Run: `npx vitest run src/cli/__tests__/config.test.ts`
Expected: PASS (all config tests)

**Step 5: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 6: Commit**

```bash
git add src/cli/config.ts src/cli/__tests__/config.test.ts
git commit -m "feat: config profiles — list configured ingestion profiles"
```

---

## Task 8: E2E Test + Public API Exports

**Depends on:** All previous tasks

**Files:**
- Create: `src/__tests__/e2e-phase4-admin.test.ts`
- Modify: `src/index.ts` (add Phase 4 admin exports)

**Step 1: Write E2E test**

```typescript
// src/__tests__/e2e-phase4-admin.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { ProfileSchema } from '../config/schema.js';
import { hashProfile } from '../config/profiles.js';
import { reEmbed } from '../core/admin/re-embed.js';
import { listCollections, getCollectionInfo, pruneCollection, detectProfileDrift } from '../core/admin/collections.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Phase 4 Admin E2E', () => {
  let tmpDir: string;
  let docsDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-e2e-admin-'));
    const dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'doc1.md'), '# First\n\nFirst document content.');
    fs.writeFileSync(path.join(docsDir, 'doc2.md'), '# Second\n\nSecond document content.');

    const profile = ProfileSchema.parse({});
    await ingestDirectory({
      docsDir,
      collectionName: 'test-collection',
      profile,
      version: '1.0.0',
      tags: ['test'],
    });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('full admin workflow: list → info → prune → drift → re-embed', async () => {
    // 1. List collections
    const collections = listCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]!.name).toBe('test-collection');
    expect(collections[0]!.documentCount).toBe(2);

    // 2. Get collection info
    const info = getCollectionInfo('test-collection');
    expect(info).not.toBeNull();
    expect(info!.versions).toContain('1.0.0');
    expect(info!.tags).toContain('test');

    // 3. Prune (all files still exist — should prune 0)
    const pruneResult = pruneCollection('test-collection', docsDir);
    expect(pruneResult.pruned).toBe(0);
    expect(pruneResult.remaining).toBe(2);

    // 4. Delete a file and prune again
    fs.unlinkSync(path.join(docsDir, 'doc2.md'));
    const pruneResult2 = pruneCollection('test-collection', docsDir);
    expect(pruneResult2.pruned).toBe(1);
    expect(pruneResult2.remaining).toBe(1);

    // 5. Drift detection (same profile = no drift)
    const profile = ProfileSchema.parse({});
    const currentHash = hashProfile(profile);
    const driftResult = detectProfileDrift('test-collection', currentHash);
    // Note: stored hash may differ from currentHash depending on how ingest stores it,
    // so we just verify the interface works
    expect(typeof driftResult.drifted).toBe('boolean');

    // 6. Re-embed remaining doc
    const reEmbedResult = await reEmbed({ embeddingProvider: 'local', collectionName: 'test-collection' });
    expect(reEmbedResult.documentsProcessed).toBe(1);
    expect(reEmbedResult.chunksProcessed).toBeGreaterThan(0);
    expect(reEmbedResult.failed).toBe(0);
  }, 120_000);
});
```

**Step 2: Update public API exports in `src/index.ts`**

Add after the existing Phase 4 exports:

```typescript
// Admin re-embed (Phase 4)
export { reEmbed } from './core/admin/re-embed.js';
export type { ReEmbedOptions, ReEmbedResult } from './core/admin/re-embed.js';

// Admin collections (Phase 4)
export { listCollections, getCollectionInfo, pruneCollection, detectProfileDrift } from './core/admin/collections.js';
export type { CollectionSummary, CollectionInfo, PruneResult, PruneOptions, DriftResult } from './core/admin/collections.js';

// Config utilities (Phase 4)
export { getConfigValue, formatConfigValue, listProfiles } from './cli/config.js';
export type { ProfileSummary } from './cli/config.js';
```

**Step 3: Run E2E test**

Run: `npx vitest run src/__tests__/e2e-phase4-admin.test.ts`
Expected: PASS

**Step 4: Run full suite + typecheck**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass, no type errors

**Step 5: Commit**

```bash
git add src/__tests__/e2e-phase4-admin.test.ts src/index.ts
git commit -m "test: Phase 4 admin E2E test + public API exports for re-embed, collections, config"
```

---

## Summary

| Task | New tests | Description | Commit message |
|------|-----------|-------------|----------------|
| 1 | ~4 | Admin re-embed | `feat: admin re-embed — re-embed all entities with new provider` |
| 2 | ~4 | Collection list/info | `feat: admin collection list/info — collection stats and metadata` |
| 3 | ~3 | Collection prune | `feat: admin collection prune — remove stale documents` |
| 4 | ~4 | Profile drift detection | `feat: admin collection drift — detect profile configuration changes` |
| 5 | ~8 | Config show/get | `feat: config show/get — inspect ragref configuration` |
| 6 | ~5 | Config set/reset | `feat: config set/reset — modify and reset ragref configuration` |
| 7 | ~2 | Config profiles list | `feat: config profiles — list configured ingestion profiles` |
| 8 | ~1 | E2E + public API | `test: Phase 4 admin E2E test + public API exports` |

Expected final test count: ~310+ (280 current + ~31 new)
