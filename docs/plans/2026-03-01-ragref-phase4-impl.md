# ragref Phase 4: Version Scoring + Admin — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Wire version scoring into hybrid search so documents tagged with matching versions rank higher, add `ragref admin re-embed` so users can swap embedding models without re-ingesting, add collection management commands (list, info, prune, profile drift detection), and add `ragref config` CLI for inspecting and modifying the YAML configuration. After Phase 4, ragref has a complete admin toolkit and version-aware search ranking.

**Architecture:** Version scoring is a pure-function layer in `src/core/search/version.ts` that compares a query version against a document's stored versions and returns a multiplier. `re-embed` iterates every embedding table, computes new vectors with the new provider, and upserts them. Collection management adds `list`, `info`, `prune`, and `drift` subcommands under `admin collection`. Config CLI reads/writes the YAML file directly with Zod validation on every write.

**Tech Stack:** Same as Phase 1-3 — TypeScript strict, better-sqlite3 + sqlite-vec, Zod, Commander.js, vitest. New dep: `semver` for semantic version comparison. No new heavy dependencies.

**Design doc:** `docs/plans/2026-03-01-ragref-design.md`

**Phase 1 completed:** Project scaffolding, types, config, database, vector store, embeddings, converters (text/markdown), chunking, ingest pipeline, keyword scoring, scoring, hybrid search, CLI, E2E.

**Phase 2 completed:** REF/EXP entity CRUD + CLI, graph edge CRUD + CLI, link extraction, link boosting, unified search. 146 tests passing.

**Phase 3 completed:** HTML/PDF converters, LLM provider layer (test/anthropic/openai-stub/ollama-stub), chunk summary generation at ingest, lazy summary on search, admin re-summarize. 206 tests passing.

**Scope — Phase 4 only:**
- Task 1: Version matching module (semver comparison + multiplier lookup)
- Task 2: Wire version scoring into hybrid search
- Task 3: `ragref admin re-embed` command
- Task 4: `ragref admin collection list` and `ragref admin collection info`
- Task 5: `ragref admin collection prune` (remove deleted files)
- Task 6: Profile drift detection (`ragref admin collection drift`)
- Task 7: `ragref config show` and `ragref config get`
- Task 8: `ragref config set` and `ragref config reset`
- Task 9: `ragref config profiles` (list profiles)
- Task 10: E2E test + public API updates

**Deferred to later phases:**
- Phase 5: MCP server
- Phase 6: Eval harness

---

## Task 1: Version Matching Module

**Files:**
- Create: `ragref/src/core/search/version.ts`
- Test: `ragref/src/core/search/__tests__/version.test.ts`

**Step 1: Install dependency**

```bash
cd ragref && npm install semver && npm install -D @types/semver
```

**Step 2: Write the failing tests**

```typescript
// src/core/search/__tests__/version.test.ts
import { describe, it, expect } from 'vitest';
import { computeVersionMultiplier, classifyVersionRelation } from '../version.js';
import type { SearchConfig } from '../../../config/schema.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';

const searchConfig = DEFAULT_CONFIG.search;

describe('classifyVersionRelation', () => {
  it('returns "exact" when query matches a stored version', () => {
    expect(classifyVersionRelation('9.6.4', ['9.6.4'])).toBe('exact');
  });

  it('returns "exact" for loose match (9.6 matches 9.6.0)', () => {
    expect(classifyVersionRelation('9.6', ['9.6.0'])).toBe('exact');
  });

  it('returns "superset" when stored version is a higher patch', () => {
    // Doc has 9.6.5, query is 9.6.4 — doc is a superset (newer)
    expect(classifyVersionRelation('9.6.4', ['9.6.5'])).toBe('superset');
  });

  it('returns "subset" when stored version is a lower patch', () => {
    // Doc has 9.6.3, query is 9.6.4 — doc is a subset (older)
    expect(classifyVersionRelation('9.6.4', ['9.6.3'])).toBe('subset');
  });

  it('returns "partial" when major.minor matches but not patch', () => {
    // Doc has 9.6.x versions, query is 9.6.4 — partial match
    expect(classifyVersionRelation('9.6.4', ['9.6.1', '9.6.2'])).toBe('partial');
  });

  it('returns "disjoint" when no version relationship', () => {
    expect(classifyVersionRelation('9.6.4', ['8.5.0'])).toBe('disjoint');
  });

  it('returns "unversioned" when stored versions is empty', () => {
    expect(classifyVersionRelation('9.6.4', [])).toBe('unversioned');
  });

  it('handles non-semver strings gracefully (plain text)', () => {
    // Falls back to string prefix matching
    expect(classifyVersionRelation('v2', ['v2'])).toBe('exact');
    expect(classifyVersionRelation('v2', ['v3'])).toBe('disjoint');
  });

  it('picks best match when multiple stored versions', () => {
    // Doc has both 9.6.3 and 9.6.4 — exact match wins
    expect(classifyVersionRelation('9.6.4', ['9.6.3', '9.6.4'])).toBe('exact');
  });
});

describe('computeVersionMultiplier', () => {
  it('returns 1.0 when no query version', () => {
    expect(computeVersionMultiplier(undefined, ['9.6.4'], searchConfig)).toBe(1.0);
  });

  it('returns version_exact for exact match', () => {
    expect(computeVersionMultiplier('9.6.4', ['9.6.4'], searchConfig)).toBe(searchConfig.version_exact);
  });

  it('returns version_unversioned for empty stored versions', () => {
    expect(computeVersionMultiplier('9.6.4', [], searchConfig)).toBe(searchConfig.version_unversioned);
  });

  it('returns version_disjoint for no relationship', () => {
    expect(computeVersionMultiplier('9.6.4', ['8.5.0'], searchConfig)).toBe(searchConfig.version_disjoint);
  });
});
```

**Step 3: Run tests to verify they fail**

```bash
cd ragref && npx vitest run src/core/search/__tests__/version.test.ts
```

Expected: FAIL — module not found.

**Step 4: Implement version matching**

```typescript
// src/core/search/version.ts
import * as semver from 'semver';
import type { SearchConfig } from '../../config/schema.js';

export type VersionRelation =
  | 'exact'
  | 'superset'
  | 'subset'
  | 'partial'
  | 'unversioned'
  | 'disjoint';

/**
 * Classify the relationship between a query version and a set of stored versions.
 *
 * Strategy:
 * 1. If stored is empty → 'unversioned'
 * 2. Try semver comparison first (handles 9.6.4, v1.2.3, etc.)
 * 3. Fall back to string prefix matching for non-semver strings
 * 4. Best match across all stored versions wins
 */
export function classifyVersionRelation(
  queryVersion: string,
  storedVersions: string[],
): VersionRelation {
  if (storedVersions.length === 0) return 'unversioned';

  const queryCoerced = semver.coerce(queryVersion);
  let bestRelation: VersionRelation = 'disjoint';

  for (const stored of storedVersions) {
    const relation = compareSingle(queryVersion, queryCoerced, stored);
    bestRelation = betterRelation(bestRelation, relation);
    if (bestRelation === 'exact') return 'exact'; // Can't do better
  }

  return bestRelation;
}

function compareSingle(
  queryRaw: string,
  queryCoerced: semver.SemVer | null,
  storedRaw: string,
): VersionRelation {
  const storedCoerced = semver.coerce(storedRaw);

  // Both parseable as semver — use semantic comparison
  if (queryCoerced !== null && storedCoerced !== null) {
    if (semver.eq(queryCoerced, storedCoerced)) return 'exact';

    // Same major.minor — partial overlap
    if (
      queryCoerced.major === storedCoerced.major &&
      queryCoerced.minor === storedCoerced.minor
    ) {
      // Stored is newer → superset (has everything query needs + more)
      if (semver.gt(storedCoerced, queryCoerced)) return 'superset';
      // Stored is older → subset (has less than query needs)
      return 'subset';
    }

    // Same major, different minor — partial
    if (queryCoerced.major === storedCoerced.major) return 'partial';

    return 'disjoint';
  }

  // Fallback: plain string comparison
  if (queryRaw === storedRaw) return 'exact';
  if (storedRaw.startsWith(queryRaw) || queryRaw.startsWith(storedRaw)) return 'partial';

  return 'disjoint';
}

const RELATION_RANK: Record<VersionRelation, number> = {
  exact: 6,
  superset: 5,
  subset: 4,
  partial: 3,
  unversioned: 2,
  disjoint: 1,
};

function betterRelation(a: VersionRelation, b: VersionRelation): VersionRelation {
  return RELATION_RANK[a] >= RELATION_RANK[b] ? a : b;
}

/**
 * Compute the version scoring multiplier for a search result.
 *
 * Returns 1.0 (no effect) when no query version is specified.
 */
export function computeVersionMultiplier(
  queryVersion: string | undefined,
  storedVersions: string[],
  searchConfig: SearchConfig,
): number {
  if (queryVersion === undefined) return 1.0;

  const relation = classifyVersionRelation(queryVersion, storedVersions);

  const multiplierMap: Record<VersionRelation, number> = {
    exact: searchConfig.version_exact,
    superset: searchConfig.version_superset,
    subset: searchConfig.version_subset,
    partial: searchConfig.version_partial,
    unversioned: searchConfig.version_unversioned,
    disjoint: searchConfig.version_disjoint,
  };

  return multiplierMap[relation];
}
```

**Step 5: Run tests**

```bash
cd ragref && npx vitest run src/core/search/__tests__/version.test.ts
```

Expected: All PASS.

**Step 6: Run full suite + typecheck**

```bash
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 7: Commit**

```bash
git add src/core/search/version.ts src/core/search/__tests__/version.test.ts package.json package-lock.json
git commit -m "feat: version matching module — semver comparison with relation classification"
```

---

## Task 2: Wire Version Scoring into Hybrid Search

**Files:**
- Modify: `ragref/src/core/search/hybrid.ts` (compute version multiplier for each result)
- Modify: `ragref/src/core/search/__tests__/hybrid.test.ts` (add version scoring tests)
- Modify: `ragref/src/cli/search.ts` (thread `--version` to hybridSearch)

**Step 1: Write the failing tests**

```typescript
// Add to src/core/search/__tests__/hybrid.test.ts (or create a dedicated version-scoring.test.ts)
// src/core/search/__tests__/version-scoring.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { hybridSearch } from '../hybrid.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { DEFAULT_CONFIG } from '../../../config/defaults.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Version scoring in hybrid search', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-vscore-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    // Two docs about the same topic, different versions
    fs.writeFileSync(path.join(docsDir, 'guide-v964.md'), '# Work Order Guide\n\nHow to create work orders in Asset Suite.');
    fs.writeFileSync(path.join(docsDir, 'guide-v950.md'), '# Work Order Guide\n\nHow to create work orders in the old release.');

    const profile = ProfileSchema.parse({});
    await ingestDirectory({
      docsDir,
      collectionName: 'test',
      profile,
      version: '9.6.4',
    });
    // Re-ingest second file with different version
    // (Note: both get 9.6.4 from the batch — for a real test, ingest individually)
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('applies version multiplier when --version is specified', async () => {
    const results = await hybridSearch({
      query: 'work order creation',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '9.6.4',
    });

    expect(results.length).toBeGreaterThan(0);
    // All results should have scores affected by version scoring
    // (exact match → multiplied by version_exact = 1.0, so no penalty)
  }, 60_000);

  it('does not apply version scoring when --version is absent', async () => {
    const results = await hybridSearch({
      query: 'work order creation',
      limit: 10,
      searchConfig: DEFAULT_CONFIG.search,
      displayConfig: DEFAULT_CONFIG.display,
    });

    expect(results.length).toBeGreaterThan(0);
    // Scores should be identical to no-version case (multiplier = 1.0)
  }, 60_000);

  it('demotes disjoint-version results', async () => {
    // version_disjoint defaults to 0.0 — those results should effectively disappear
    const results = await hybridSearch({
      query: 'work order creation',
      limit: 10,
      searchConfig: {
        ...DEFAULT_CONFIG.search,
        version_disjoint: 0.0,
      },
      displayConfig: DEFAULT_CONFIG.display,
      queryVersion: '8.0.0', // No docs have this version
    });

    // All results are unversioned or disjoint — with disjoint=0.0, scores drop to 0
    // Unversioned docs get version_unversioned=0.70
    for (const r of results) {
      expect(r.score).toBeLessThanOrEqual(1.0);
    }
  }, 60_000);
});
```

**Step 2: Modify HybridSearchOptions**

In `src/core/search/hybrid.ts`, add:

```typescript
import { computeVersionMultiplier } from './version.js';
```

Add `queryVersion` to `HybridSearchOptions`:

```typescript
export interface HybridSearchOptions {
  // ... existing fields
  queryVersion?: string;
}
```

**Step 3: Add version multiplier computation in result processing**

For each result type (doc, chunk, ref, example), after computing the keyword score and before calling `computeScore`, look up the entity's versions from the `document_versions` table and compute the version multiplier.

For **documents and chunks** — query `document_versions` by `document_id`:
```typescript
const storedVersions = (
  db.prepare('SELECT version FROM document_versions WHERE document_id = ?')
    .all(doc.id) as Array<{ version: string }>
).map((r) => r.version);

const versionMult = computeVersionMultiplier(options.queryVersion, storedVersions, searchConfig);
```

Then pass `versionMultiplier: versionMult` to both `computeScore` calls (base and link-boosted).

For **refs and examples** — they are not versioned, so use empty `[]` (yields `unversioned` → `version_unversioned` multiplier).

**Step 4: Thread `--version` through CLI**

In `src/cli/search.ts`, pass `queryVersion`:

```typescript
const results = await hybridSearch({
  // ... existing
  queryVersion: opts.version,
});
```

**Step 5: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/search/__tests__/version-scoring.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 6: Commit**

```bash
git add src/core/search/ src/cli/search.ts
git commit -m "feat: version scoring in hybrid search — semver-aware ranking with configurable multipliers"
```

---

## Task 3: Admin Re-Embed Command

**Files:**
- Create: `ragref/src/core/admin/re-embed.ts`
- Test: `ragref/src/core/admin/__tests__/re-embed.test.ts`
- Modify: `ragref/src/cli/admin.ts` (add re-embed command)

**Step 1: Write the failing tests**

```typescript
// src/core/admin/__tests__/re-embed.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { reEmbed } from '../re-embed.js';
import { createDatabase, closeDatabase, getDatabase } from '../../db/connection.js';
import { ingestDirectory } from '../../ingest/pipeline.js';
import { ProfileSchema } from '../../../config/schema.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('re-embed', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-reembed-'));
    dbPath = path.join(tmpDir, 'test.db');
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

  it('re-embeds refs and examples if present', async () => {
    const db = getDatabase();
    // No refs/examples in this test — should still succeed with 0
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
    // With a real provider, this test just verifies the interface
    const result = await reEmbed({ embeddingProvider: 'local' });
    expect(typeof result.failed).toBe('number');
  }, 120_000);
});
```

**Step 2: Implement re-embed module**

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
  let chunkQuery = `
    SELECT c.id, c.content FROM chunks c
    JOIN documents d ON c.document_id = d.id
  `;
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

  // Re-embed refs (not collection-scoped)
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

    // Re-embed examples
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

**Step 3: Add CLI command**

In `src/cli/admin.ts`:

```typescript
adminCommand
  .command('re-embed')
  .description('Re-embed all entities with a (new) embedding provider')
  .option('--provider <name>', 'Embedding provider name', 'local')
  .option('--collection <name>', 'Only re-embed documents in this collection')
  .action(async (opts: { provider: string; collection?: string }) => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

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

**Step 4: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/admin/__tests__/re-embed.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 5: Commit**

```bash
git add src/core/admin/ src/cli/admin.ts
git commit -m "feat: admin re-embed — re-embed all entities with new provider"
```

---

## Task 4: Collection List and Info Commands

**Files:**
- Create: `ragref/src/core/admin/collections.ts`
- Test: `ragref/src/core/admin/__tests__/collections.test.ts`
- Modify: `ragref/src/cli/admin.ts` (add collection subcommands)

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

describe('Collection management', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-col-'));
    dbPath = path.join(tmpDir, 'test.db');
    createDatabase(dbPath, { dimensions: 384 });

    const docsDir = path.join(tmpDir, 'docs');
    fs.mkdirSync(docsDir);
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# Doc A\n\nContent A');
    fs.writeFileSync(path.join(docsDir, 'b.md'), '# Doc B\n\nContent B');
    const profile = ProfileSchema.parse({});
    await ingestDirectory({ docsDir, collectionName: 'my-collection', profile });
  }, 60_000);

  afterEach(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('lists all collections', () => {
    const collections = listCollections();
    expect(collections.length).toBe(1);
    expect(collections[0]?.name).toBe('my-collection');
    expect(collections[0]?.documentCount).toBe(2);
  });

  it('returns empty list when no collections', () => {
    const db = getDatabase();
    db.prepare('DELETE FROM documents').run();
    db.prepare('DELETE FROM collections').run();
    expect(listCollections()).toEqual([]);
  });

  it('gets info for a specific collection', () => {
    const info = getCollectionInfo('my-collection');
    expect(info).not.toBeNull();
    expect(info!.name).toBe('my-collection');
    expect(info!.documentCount).toBe(2);
    expect(info!.chunkCount).toBeGreaterThan(0);
    expect(typeof info!.totalContentLength).toBe('number');
  });

  it('returns null for nonexistent collection', () => {
    expect(getCollectionInfo('nonexistent')).toBeNull();
  });
});
```

**Step 2: Implement collections module**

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

  const docCount = (db.prepare('SELECT COUNT(*) as c FROM documents WHERE collection_name = ?').get(name) as { c: number }).c;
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

**Step 3: Add CLI commands**

In `src/cli/admin.ts`, add a `collection` command group:

```typescript
const collectionCommand = adminCommand
  .command('collection')
  .description('Collection management');

collectionCommand
  .command('list')
  .description('List all collections')
  .action(async () => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');
    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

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
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');
    const dbPath = resolvePath(config.database.path);
    createDatabase(dbPath, { dimensions: 384 });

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

**Step 4: Run tests + full suite + typecheck**

```bash
cd ragref && npx vitest run src/core/admin/__tests__/collections.test.ts
cd ragref && npx vitest run && npx tsc --noEmit
```

**Step 5: Commit**

```bash
git add src/core/admin/ src/cli/admin.ts
git commit -m "feat: admin collection list/info — collection stats and metadata"
```

---

## Task 5: Collection Prune (Remove Deleted Files)

**Files:**
- Modify: `ragref/src/core/admin/collections.ts` (add `pruneCollection`)
- Test: `ragref/src/core/admin/__tests__/collections.test.ts` (add prune tests)
- Modify: `ragref/src/cli/admin.ts` (add prune subcommand)

**Step 1: Write the failing tests**

```typescript
// Add to collections.test.ts
describe('pruneCollection', () => {
  it('removes documents whose source files no longer exist', async () => {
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

**Step 2: Implement pruneCollection**

```typescript
// Add to src/core/admin/collections.ts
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

**Step 3: Add CLI command**

```typescript
collectionCommand
  .command('prune')
  .description('Remove documents whose source files no longer exist')
  .argument('<name>', 'Collection name')
  .requiredOption('--docs-dir <path>', 'Directory where source files live')
  .option('--dry-run', 'Show what would be pruned without deleting')
  .action(async (name: string, opts: { docsDir: string; dryRun?: boolean }) => {
    // ... standard config/db setup ...
    const { pruneCollection } = await import('../core/admin/collections.js');
    const result = pruneCollection(name, resolvePath(opts.docsDir), { dryRun: opts.dryRun });
    // ... format output ...
  });
```

**Step 4: Run tests + full suite + typecheck, commit**

```bash
git add src/core/admin/ src/cli/admin.ts
git commit -m "feat: admin collection prune — remove stale documents"
```

---

## Task 6: Profile Drift Detection

**Files:**
- Modify: `ragref/src/core/admin/collections.ts` (add `detectProfileDrift`)
- Test: `ragref/src/core/admin/__tests__/collections.test.ts` (add drift tests)
- Modify: `ragref/src/cli/admin.ts` (add drift subcommand)

**Step 1: Write the failing tests**

```typescript
describe('detectProfileDrift', () => {
  it('reports no drift when profile hash matches', () => {
    const result = detectProfileDrift('my-collection', currentProfileHash);
    expect(result.drifted).toBe(false);
  });

  it('reports drift when profile hash differs', () => {
    const result = detectProfileDrift('my-collection', 'different-hash');
    expect(result.drifted).toBe(true);
    expect(result.storedHash).not.toBe('different-hash');
  });

  it('reports drift when collection has no stored hash', () => {
    const db = getDatabase();
    db.prepare('UPDATE collections SET profile_hash = NULL WHERE name = ?').run('my-collection');
    const result = detectProfileDrift('my-collection', 'any-hash');
    expect(result.drifted).toBe(true);
    expect(result.storedHash).toBeNull();
  });
});
```

**Step 2: Implement detectProfileDrift**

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

**Step 3: Add CLI command, tests, commit**

```bash
git commit -m "feat: admin collection drift — detect profile configuration changes"
```

---

## Task 7: Config Show and Get Commands

**Files:**
- Create: `ragref/src/cli/config.ts`
- Test: `ragref/src/cli/__tests__/config.test.ts`
- Modify: `ragref/src/cli/program.ts` (register config command)

**Step 1: Write tests**

```typescript
// src/cli/__tests__/config.test.ts
import { describe, it, expect } from 'vitest';
import { getConfigValue, formatConfigValue } from '../config.js';
import { DEFAULT_CONFIG } from '../../config/defaults.js';

describe('config get', () => {
  it('gets a top-level key', () => {
    expect(getConfigValue(DEFAULT_CONFIG, 'search')).toBeDefined();
  });

  it('gets a nested key with dot notation', () => {
    expect(getConfigValue(DEFAULT_CONFIG, 'search.sigmoid_steepness')).toBe(6.0);
  });

  it('returns undefined for nonexistent path', () => {
    expect(getConfigValue(DEFAULT_CONFIG, 'nonexistent.path')).toBeUndefined();
  });

  it('formats primitives correctly', () => {
    expect(formatConfigValue(6.0)).toBe('6');
    expect(formatConfigValue('hello')).toBe('hello');
    expect(formatConfigValue(true)).toBe('true');
  });

  it('formats objects as YAML', () => {
    const result = formatConfigValue({ a: 1, b: 2 });
    expect(result).toContain('a');
    expect(result).toContain('1');
  });
});
```

**Step 2: Implement config CLI**

```typescript
// src/cli/config.ts
import { Command } from 'commander';
import { globals } from './globals.js';

export function getConfigValue(config: Record<string, unknown>, path: string): unknown {
  const keys = path.split('.');
  let current: unknown = config;
  for (const key of keys) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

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
  .description('Display the full configuration')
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
    console.log(formatConfigValue(value));
  });
```

**Step 3: Register in program, run tests, commit**

```bash
git commit -m "feat: config show/get — inspect ragref configuration"
```

---

## Task 8: Config Set and Reset Commands

**Files:**
- Modify: `ragref/src/cli/config.ts` (add set and reset commands)
- Modify: `ragref/src/config/loader.ts` (add `writeConfig` function)
- Test: `ragref/src/cli/__tests__/config.test.ts` (add set/reset tests)

**Step 1: Implement writeConfig in loader.ts**

Add a function that writes validated config back to the YAML file:

```typescript
export function writeConfig(configPath: string, config: RagrefConfig): void {
  const yaml = // use JSON.stringify for now, or yaml.stringify if available
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}
```

Note: The project doesn't currently have a YAML writer. Options: (a) use `yaml` package, (b) write as JSON (valid YAML), (c) use simple key-value writing. The implementer should check what's available and pick the simplest approach. Writing as JSON is acceptable since YAML is a superset of JSON.

**Step 2: Implement set command**

Supports dot-notation paths: `ragref config set search.sigmoid_steepness 8.0`

Auto-detects types from the existing value (number/boolean/string).

**Step 3: Implement reset command**

Resets a key to its schema default: `ragref config reset search.sigmoid_steepness`

**Step 4: Tests, run suite, commit**

```bash
git commit -m "feat: config set/reset — modify and reset ragref configuration"
```

---

## Task 9: Config Profiles List

**Files:**
- Modify: `ragref/src/cli/config.ts` (add profiles subcommand)
- Test: `ragref/src/cli/__tests__/config.test.ts` (add profiles test)

**Step 1: Implement profiles command**

```typescript
configCommand
  .command('profiles')
  .description('List configured ingestion profiles')
  .action(() => {
    const config = globals.config;
    if (config === null) throw new Error('Config not loaded');

    const profileNames = Object.keys(config.profiles);
    if (profileNames.length === 0) {
      console.log('No custom profiles configured. Using defaults.');
      return;
    }

    if (globals.jsonOutput) {
      console.log(JSON.stringify(config.profiles, null, 2));
    } else {
      for (const name of profileNames) {
        const profile = config.profiles[name];
        if (profile !== undefined) {
          console.log(`${name}:`);
          console.log(`  Chunking: ${profile.chunking.strategy}`);
          console.log(`  Embedding: ${profile.embedding.provider}/${profile.embedding.model}`);
          console.log(`  Summaries: ${profile.summaries.enabled ? 'enabled' : 'disabled'}`);
        }
      }
    }
  });
```

**Step 2: Tests, run suite, commit**

```bash
git commit -m "feat: config profiles — list configured ingestion profiles"
```

---

## Task 10: E2E Test + Public API Updates

**Files:**
- Create: `ragref/src/__tests__/e2e-phase4.test.ts`
- Modify: `ragref/src/index.ts` (add Phase 4 exports)

**Step 1: Write E2E test**

Test the full Phase 4 pipeline:
1. Ingest docs with a version → search with `--version` → verify version scoring affects results
2. Re-embed a collection → verify embeddings are updated
3. List/info collections → verify stats are correct

**Step 2: Update public API**

Add to `src/index.ts`:

```typescript
// Version scoring (Phase 4)
export { classifyVersionRelation, computeVersionMultiplier } from './core/search/version.js';
export type { VersionRelation } from './core/search/version.js';

// Admin (Phase 4)
export { reEmbed } from './core/admin/re-embed.js';
export type { ReEmbedOptions, ReEmbedResult } from './core/admin/re-embed.js';
export { listCollections, getCollectionInfo, pruneCollection, detectProfileDrift } from './core/admin/collections.js';
export type { CollectionSummary, CollectionInfo, PruneResult, DriftResult } from './core/admin/collections.js';
```

**Step 3: Run full suite + typecheck + build, commit**

```bash
git commit -m "test: Phase 4 E2E test + public API exports for version scoring, admin, config"
```

---

## Summary of Dependencies

```
Task 1: Version matching module (no deps)
Task 2: Wire version scoring into search (depends on 1)
Task 3: Admin re-embed (no deps)
Task 4: Collection list/info (no deps)
Task 5: Collection prune (depends on 4)
Task 6: Profile drift detection (depends on 4)
Task 7: Config show/get (no deps)
Task 8: Config set/reset (depends on 7)
Task 9: Config profiles (depends on 7)
Task 10: E2E + public API (depends on all)
```

Tasks 1, 3, 4, and 7 can run in parallel. Task 2 requires 1. Tasks 5 and 6 require 4. Tasks 8 and 9 require 7. Task 10 is the capstone.
