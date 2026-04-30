# Real-World Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire up configurable embedding models, re-ingest AS9 docs with proper chunking, port gold queries, and run eval baseline.

**Architecture:** Fix the `model` config plumbing in the embedding provider so future model swaps are config-only. Delete the existing DB, re-ingest all 18 modules with `auto` chunking and `markdown` conversion. Port 15 ASrag gold queries to ragref format. Run `eval run` for baseline scores.

**Tech Stack:** TypeScript, @huggingface/transformers, better-sqlite3, sqlite-vec, vitest

**Design doc:** `docs/plans/2026-03-20-real-world-validation-design.md`

---

## File Structure

### Modified files (embedding plumbing)

| File | Responsibility | Change |
|------|----------------|--------|
| `src/providers/embeddings/local.ts` | Local provider | Accept model name, look up HF ID + dims from registry |
| `src/providers/embeddings/index.ts` | Provider factory | Accept `EmbeddingConfig`, pass to constructors |
| `src/providers/embeddings/__tests__/local.test.ts` | Provider tests | Test configurable model selection |
| `src/cli/globals.ts` | CLI shared state | Add `embeddingDimensions: number \| null` |
| `src/cli/index.ts` | CLI entry | Resolve dimensions in `preAction` hook |
| `src/cli/ingest.ts` | Ingest CLI | Use `globals.embeddingDimensions` |
| `src/cli/admin.ts` | Admin CLI | Use `globals.embeddingDimensions` |
| `src/cli/search.ts` | Search CLI | Use `globals.embeddingDimensions` |
| `src/cli/eval.ts` | Eval CLI | Use `globals.embeddingDimensions` |
| `src/cli/ref.ts` | Ref CLI | Use `globals.embeddingDimensions` |
| `src/cli/example.ts` | Example CLI | Use `globals.embeddingDimensions` |
| `src/cli/graph.ts` | Graph CLI | Use `globals.embeddingDimensions` |
| `src/cli/show.ts` | Show CLI | Use `globals.embeddingDimensions` |
| `src/core/ingest/pipeline.ts` | Ingest pipeline | Pass `EmbeddingConfig` to `createEmbeddingProvider` |
| `src/core/search/semantic.ts` | Vector search | Accept optional `EmbeddingConfig` |
| `src/core/search/hybrid.ts` | Hybrid search | Pipe `EmbeddingConfig` to `vectorSearch` |
| `src/core/admin/re-embed.ts` | Re-embed admin | Accept optional `EmbeddingConfig` |
| `src/core/entities/refs.ts` | Ref CRUD | Accept optional `EmbeddingConfig` |
| `src/core/entities/examples.ts` | Example CRUD | Accept optional `EmbeddingConfig` |
| `src/eval/compare.ts` | Eval compare | Dynamic dimensions from provider |
| `src/mcp/index.ts` | MCP entry | Dynamic dimensions from config |

### New files

| File | Responsibility |
|------|----------------|
| `eval/gold-queries-as9.json` | 15 ported gold queries from ASrag in ragref format |

---

## Task 1: Make `LocalEmbeddingProvider` Accept Model from Config

**Files:**
- Modify: `src/providers/embeddings/local.ts`
- Modify: `src/providers/embeddings/index.ts`
- Modify: `src/providers/embeddings/__tests__/local.test.ts`

- [ ] **Step 1: Write failing tests for configurable model**

Add tests to `src/providers/embeddings/__tests__/local.test.ts`:

```typescript
it('accepts model name from config and sets dimensions accordingly', async () => {
  const provider = new LocalEmbeddingProvider('all-MiniLM-L6-v2');
  expect(provider.modelId).toBe('Xenova/all-MiniLM-L6-v2');
  expect(provider.dimensions).toBe(384);
});

it('defaults to all-MiniLM-L6-v2 when no model specified', async () => {
  const provider = new LocalEmbeddingProvider();
  expect(provider.modelId).toBe('Xenova/all-MiniLM-L6-v2');
  expect(provider.dimensions).toBe(384);
});

it('throws on unknown model name', () => {
  expect(() => new LocalEmbeddingProvider('nonexistent-model')).toThrow(
    /Unknown local embedding model/,
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/providers/embeddings/__tests__/local.test.ts`
Expected: FAIL — `LocalEmbeddingProvider` constructor doesn't accept arguments

- [ ] **Step 3: Implement configurable `LocalEmbeddingProvider`**

Replace `src/providers/embeddings/local.ts`:

```typescript
import type { EmbeddingProvider } from './interface.js';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';

// ── Supported local models ────────────────────────────────────────

interface LocalModelSpec {
  readonly hfId: string;
  readonly dimensions: number;
}

const LOCAL_MODELS: Record<string, LocalModelSpec> = {
  'all-MiniLM-L6-v2': { hfId: 'Xenova/all-MiniLM-L6-v2', dimensions: 384 },
};

const DEFAULT_MODEL = 'all-MiniLM-L6-v2';

// ── Pipeline singleton (keyed by model ID) ────────────────────────

let pipelineInstance: FeatureExtractionPipeline | null = null;
let pipelineModelId: string | null = null;

// ── Provider ──────────────────────────────────────────────────────

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly hfId: string;

  constructor(modelName?: string) {
    const name = modelName ?? DEFAULT_MODEL;
    const spec = LOCAL_MODELS[name];
    if (spec === undefined) {
      const available = Object.keys(LOCAL_MODELS).join(', ');
      throw new Error(
        `Unknown local embedding model: "${name}". Available: ${available}`,
      );
    }
    this.hfId = spec.hfId;
    this.modelId = spec.hfId;
    this.dimensions = spec.dimensions;
  }

  private async getPipeline(): Promise<FeatureExtractionPipeline> {
    if (pipelineInstance === null || pipelineModelId !== this.hfId) {
      const { pipeline } = await import('@huggingface/transformers');
      pipelineInstance = await pipeline('feature-extraction', this.hfId, {
        dtype: 'fp32',
      });
      pipelineModelId = this.hfId;
    }
    return pipelineInstance;
  }

  async embed(text: string): Promise<number[]> {
    const pipe = await this.getPipeline();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data as Float32Array);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const pipe = await this.getPipeline();
    const results: number[][] = [];
    for (const text of texts) {
      const output = await pipe(text, { pooling: 'mean', normalize: true });
      results.push(Array.from(output.data as Float32Array));
    }
    return results;
  }
}
```

- [ ] **Step 4: Update `createEmbeddingProvider` to pass config**

Replace `src/providers/embeddings/index.ts`:

```typescript
export type { EmbeddingProvider } from './interface.js';

import type { EmbeddingProvider } from './interface.js';
import type { EmbeddingConfig } from '../../config/schema.js';

type ProviderFactory = (config?: EmbeddingConfig) => Promise<EmbeddingProvider>;

const registry: Record<string, ProviderFactory> = {
  local: async (config) => {
    const { LocalEmbeddingProvider } = await import('./local.js');
    return new LocalEmbeddingProvider(config?.model);
  },
  openai: async () => {
    const { OpenAIEmbeddingProvider } = await import('./openai.js');
    return new OpenAIEmbeddingProvider();
  },
};

export async function createEmbeddingProvider(
  name: string,
  config?: EmbeddingConfig,
): Promise<EmbeddingProvider> {
  const factory = registry[name];
  if (factory === undefined) {
    throw new Error(
      `Unknown embedding provider: "${name}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return factory(config);
}
```

- [ ] **Step 5: Run all embedding tests**

Run: `npx vitest run src/providers/embeddings/`
Expected: All PASS

- [ ] **Step 6: Commit**

```bash
git add src/providers/embeddings/
git commit -m "feat: make LocalEmbeddingProvider accept model name from config

The model config field existed in the schema but was ignored.
Now LocalEmbeddingProvider uses a static model registry to map
config model names to HuggingFace IDs and dimensions.
createEmbeddingProvider() accepts optional EmbeddingConfig."
```

---

## Task 2: Resolve Embedding Dimensions at CLI Startup

**Files:**
- Modify: `src/cli/globals.ts`
- Modify: `src/cli/index.ts`

The problem: 9 CLI files and 12 callsites hardcode `{ dimensions: 384 }`. Many use sync `ensureDb()` helpers. Rather than making all those async, we resolve dimensions once at startup in `globals` so all sync `ensureDb()` functions can read it.

- [ ] **Step 1: Add `embeddingDimensions` to globals**

In `src/cli/globals.ts`, add the field:

```typescript
export const globals: {
  config: RagrefConfig | null;
  verbose: boolean;
  jsonOutput: boolean;
  quiet: boolean;
  embeddingDimensions: number;
} = {
  config: null,
  verbose: false,
  jsonOutput: false,
  quiet: false,
  embeddingDimensions: 384,  // default, overwritten at startup
};
```

- [ ] **Step 2: Resolve dimensions in `preAction` hook**

In `src/cli/index.ts`, the `preAction` hook resolves config. Make it async and also resolve dimensions:

```typescript
import { resolveProfile } from '../config/profiles.js';
import { createEmbeddingProvider } from '../providers/embeddings/index.js';

// ... existing code ...

  .hook('preAction', async (thisCommand) => {
    const opts = thisCommand.opts() as {
      c?: string[];
      db?: string;
      verbose?: boolean;
      json?: boolean;
      quiet?: boolean;
    };

    globals.config = resolveConfig({
      overrides: opts.c,
      dbPath: opts.db,
    });
    globals.verbose = opts.verbose ?? false;
    globals.jsonOutput = opts.json ?? false;
    globals.quiet = opts.quiet ?? false;

    // Resolve embedding dimensions from config
    const { profile } = resolveProfile(globals.config, { collectionName: 'default' });
    const provider = await createEmbeddingProvider(
      profile.embedding.provider,
      profile.embedding,
    );
    globals.embeddingDimensions = provider.dimensions;
  });
```

Note: Commander supports async hooks — `preAction` can return a Promise.

- [ ] **Step 3: Run full test suite to verify no regressions**

Run: `npx vitest run`
Expected: All 458 tests PASS

- [ ] **Step 4: Commit**

```bash
git add src/cli/globals.ts src/cli/index.ts
git commit -m "feat: resolve embedding dimensions at CLI startup

globals.embeddingDimensions is set in the preAction hook
by creating a provider from the resolved profile config.
All CLI commands can now read dimensions without async."
```

---

## Task 3: Replace Hardcoded `dimensions: 384` in All CLI Files

**Files:**
- Modify: `src/cli/ingest.ts` (1 callsite)
- Modify: `src/cli/admin.ts` (4 callsites)
- Modify: `src/cli/search.ts` (1 callsite)
- Modify: `src/cli/eval.ts` (2 callsites)
- Modify: `src/cli/ref.ts` (1 callsite)
- Modify: `src/cli/example.ts` (1 callsite)
- Modify: `src/cli/graph.ts` (1 callsite)
- Modify: `src/cli/show.ts` (1 callsite)

All changes follow the same pattern: replace `{ dimensions: 384 }` with `{ dimensions: globals.embeddingDimensions }`.

- [ ] **Step 1: Update all 9 CLI files**

In each file, find `createDatabase(dbPath, { dimensions: 384 })` and replace `384` with `globals.embeddingDimensions`.

For files with `ensureDb()` helpers (`admin.ts`, `ref.ts`, `example.ts`, `graph.ts`), the helper reads `globals.config` — now also read `globals.embeddingDimensions`:

```typescript
function ensureDb(): void {
  const config = globals.config;
  if (config === null) throw new Error('Config not loaded');
  const dbPath = resolvePath(config.database.path);
  createDatabase(dbPath, { dimensions: globals.embeddingDimensions });
}
```

For `admin.ts`, also update the 3 direct `createDatabase` calls in `init`, `stats`, and `re-summarize` actions.

For `show.ts`, `ingest.ts`, `search.ts`, `eval.ts` — same replacement inline.

- [ ] **Step 2: Run full test suite**

Run: `npx vitest run`
Expected: All 458 tests PASS (tests don't go through CLI entry point, so they still use their own hardcoded 384)

- [ ] **Step 3: Commit**

```bash
git add src/cli/
git commit -m "refactor: replace hardcoded dimensions: 384 in all CLI files

All 12 callsites now read globals.embeddingDimensions,
which is resolved at startup from the embedding config."
```

---

## Task 4: Wire `EmbeddingConfig` Through Internal Callsites

**Files:**
- Modify: `src/core/ingest/pipeline.ts`
- Modify: `src/core/search/semantic.ts`
- Modify: `src/core/search/hybrid.ts`
- Modify: `src/core/admin/re-embed.ts`
- Modify: `src/core/entities/refs.ts`
- Modify: `src/core/entities/examples.ts`
- Modify: `src/eval/compare.ts`
- Modify: `src/mcp/index.ts`

These are the non-CLI callsites that call `createEmbeddingProvider`. The goal: pass `EmbeddingConfig` so the correct model is used.

- [ ] **Step 1: Update `src/core/ingest/pipeline.ts`**

Line 119-121, pass full embedding config:

```typescript
const embeddingProvider = await createEmbeddingProvider(
  options.profile.embedding.provider,
  options.profile.embedding,
);
```

- [ ] **Step 2: Update `src/core/search/semantic.ts`**

Add `embeddingConfig` to options, pass through:

```typescript
import type { EmbeddingConfig } from '../../config/schema.js';

export async function vectorSearch(options: {
  query: string;
  table: string;
  idColumn: string;
  limit: number;
  embeddingProvider?: string;
  embeddingConfig?: EmbeddingConfig;
}): Promise<VectorResult[]> {
  const db = getDatabase();
  const provider = await createEmbeddingProvider(
    options.embeddingProvider ?? 'local',
    options.embeddingConfig,
  );
  const queryEmbedding = await provider.embed(options.query);
  const store = new SqliteVecStore(db);
  return store.findNearest(options.table, options.idColumn, queryEmbedding, options.limit);
}
```

- [ ] **Step 3: Update `src/core/search/hybrid.ts`**

Add `embeddingConfig` to `HybridSearchOptions`:

```typescript
export interface HybridSearchOptions {
  // ... existing fields ...
  embeddingConfig?: EmbeddingConfig;
}
```

Add import: `import type { EmbeddingConfig } from '../../config/schema.js';`

Pass it through to all 4 `vectorSearch` calls:

```typescript
searchDoc
  ? vectorSearch({
      query,
      table: 'document_embeddings',
      idColumn: 'document_id',
      limit: overfetch,
      embeddingConfig: options.embeddingConfig,
    })
  : Promise.resolve([]),
// ... same for chunk, ref, example vectorSearch calls
```

- [ ] **Step 4: Update `src/core/admin/re-embed.ts`**

Add `embeddingConfig` to `ReEmbedOptions`:

```typescript
import type { EmbeddingConfig } from '../../config/schema.js';

export interface ReEmbedOptions {
  embeddingProvider: string;
  embeddingConfig?: EmbeddingConfig;
  collectionName?: string;
}
```

Pass it in the `createEmbeddingProvider` call:

```typescript
const provider = await createEmbeddingProvider(options.embeddingProvider, options.embeddingConfig);
```

- [ ] **Step 5: Update `src/core/entities/refs.ts` and `examples.ts`**

Both files have `createEmbeddingProvider('local')` calls in create/update functions. Add optional `embeddingConfig` to their option interfaces:

In `refs.ts`, update `CreateRefOptions` and `UpdateRefOptions`:
```typescript
embeddingConfig?: EmbeddingConfig;
```

Then change calls from:
```typescript
const embeddingProvider = await createEmbeddingProvider('local');
```
To:
```typescript
const embeddingProvider = await createEmbeddingProvider(
  options.embeddingConfig?.provider ?? 'local',
  options.embeddingConfig,
);
```

Same pattern for `examples.ts` (`CreateExampleOptions`, `UpdateExampleOptions`).

Add import to both: `import type { EmbeddingConfig } from '../../config/schema.js';`

- [ ] **Step 6: Update `src/eval/compare.ts`**

Remove the `DEFAULT_DIMENSIONS` constant. Resolve dimensions dynamically:

```typescript
// At the top of runCompare, after destructuring options:
const { profile: defaultProfile } = resolveProfile(config, { collectionName: 'default' });
const defaultProvider = await createEmbeddingProvider(
  defaultProfile.embedding.provider,
  defaultProfile.embedding,
);
const resolvedDimensions = options.dimensions ?? defaultProvider.dimensions;
```

Use `resolvedDimensions` everywhere `DEFAULT_DIMENSIONS` and `dimensions` were used.

- [ ] **Step 7: Update `src/mcp/index.ts`**

Replace hardcoded dimensions. The MCP entry needs to become async:

```typescript
import { createEmbeddingProvider } from '../providers/embeddings/index.js';
import { resolveProfile } from '../config/profiles.js';

// ... existing config resolution ...

const { profile } = resolveProfile(config, {});
const embeddingProvider = await createEmbeddingProvider(
  profile.embedding.provider,
  profile.embedding,
);
createDatabase(resolvedDbPath, { dimensions: embeddingProvider.dimensions });
```

If the top-level MCP entry isn't already async/top-level-await, wrap in an async IIFE or use top-level await (the project uses ESM with `"type": "module"`, so top-level await is supported).

- [ ] **Step 8: Run full test suite**

Run: `npx vitest run`
Expected: All 458 tests PASS

- [ ] **Step 9: Commit**

```bash
git add src/core/ src/eval/ src/mcp/
git commit -m "feat: wire EmbeddingConfig through all internal callsites

Ingest pipeline, hybrid search, re-embed, refs, examples,
eval compare, and MCP server all pass EmbeddingConfig to
createEmbeddingProvider for correct model selection."
```

---

## Task 5: Port ASrag Gold Queries to Ragref Format

**Files:**
- Create: `eval/gold-queries-as9.json`

Source: `ASrag/gold-queries/queries.json` (15 queries, already in the workspace at `/home/guy/devops/playwright/assetsuite/ASrag/gold-queries/queries.json`)

- [ ] **Step 1: Create the `eval/` directory and gold queries file**

```bash
mkdir -p eval
```

Write `eval/gold-queries-as9.json`:

```json
[
  {
    "id": "QRY001",
    "query": "What are the steps to create a Work Order in Asset Suite?",
    "expectedKeywords": [["Work Order", "Task", "life cycle", "M100", "Header"]],
    "expectedCount": 2,
    "tags": ["subsystem:work-management", "difficulty:easy", "category:flow"]
  },
  {
    "id": "QRY002",
    "query": "What fields are on the Work Request panel M010?",
    "expectedKeywords": [["M010", "Work Request", "Work Against", "minor maintenance"]],
    "expectedCount": 1,
    "tags": ["subsystem:work-management", "difficulty:easy", "category:field"]
  },
  {
    "id": "QRY003",
    "query": "How do I navigate to the Work Task Outline panel M100?",
    "expectedKeywords": [["M100", "Work Task Outline", "Application Menu", "Work Management"]],
    "expectedCount": 2,
    "tags": ["subsystem:work-management", "difficulty:easy", "category:navigation"]
  },
  {
    "id": "QRY004",
    "query": "What is Action Tracking used for in Asset Suite?",
    "expectedKeywords": [["Action Request", "Action Assignment", "actionable events", "tracking"]],
    "expectedCount": 1,
    "tags": ["subsystem:action-tracking", "difficulty:easy", "category:concept"]
  },
  {
    "id": "QRY005",
    "query": "How do I create an Action Request in Action Tracking?",
    "expectedKeywords": [["Action Request", "create", "owner", "approve"]],
    "expectedCount": 2,
    "tags": ["subsystem:action-tracking", "difficulty:medium", "category:flow"]
  },
  {
    "id": "QRY006",
    "query": "How do I request equipment isolation for maintenance in Asset Suite?",
    "expectedKeywords": [["Clearance Request", "isolation", "equipment", "operations"]],
    "expectedCount": 1,
    "tags": ["subsystem:equipment-tag-out", "difficulty:medium", "category:flow"]
  },
  {
    "id": "QRY007",
    "query": "What are the statuses of a Clearance Order in Equipment Tag Out?",
    "expectedKeywords": [["Clearance Order", "status", "isolation boundary", "steps"]],
    "expectedCount": 1,
    "tags": ["subsystem:equipment-tag-out", "difficulty:medium", "category:concept"]
  },
  {
    "id": "QRY008",
    "query": "How do I plan isolation boundary steps for a Clearance Order?",
    "expectedKeywords": [["isolation boundary", "steps", "Clearance Order", "Holder"]],
    "expectedCount": 2,
    "tags": ["subsystem:equipment-tag-out", "difficulty:hard", "category:flow"]
  },
  {
    "id": "QRY009",
    "query": "How do I create a Material Request for a catalog item?",
    "expectedKeywords": [["Material Request", "catalog", "item", "Work Order"]],
    "expectedCount": 2,
    "tags": ["subsystem:inventory-management", "difficulty:medium", "category:flow"]
  },
  {
    "id": "QRY010",
    "query": "What is the Master Materials Catalog and how do I create a new Catalog ID?",
    "expectedKeywords": [["Catalog ID", "Master Materials", "new item", "catalog"]],
    "expectedCount": 2,
    "tags": ["subsystem:inventory-management", "difficulty:medium", "category:concept"]
  },
  {
    "id": "QRY011",
    "query": "How do I record Work Order task completion details?",
    "expectedKeywords": [["completion", "M300", "Work Completion", "task"]],
    "expectedCount": 2,
    "tags": ["subsystem:work-management", "difficulty:medium", "category:flow"]
  },
  {
    "id": "QRY012",
    "query": "How do I create a Purchase Requisition for a catalog item?",
    "expectedKeywords": [["Purchase Requisition", "catalog", "PR", "requisition"]],
    "expectedCount": 2,
    "tags": ["subsystem:purchasing", "difficulty:medium", "category:flow"]
  },
  {
    "id": "QRY013",
    "query": "Where do I find and search for controlled documents and records?",
    "expectedKeywords": [["controlled document", "record", "locate", "retrieve"]],
    "expectedCount": 1,
    "tags": ["subsystem:document-management", "difficulty:easy", "category:navigation"]
  },
  {
    "id": "QRY014",
    "query": "What is the difference between a Work Request and a Work Order?",
    "expectedKeywords": [["Work Request", "Work Order", "initiation", "planning"]],
    "expectedCount": 3,
    "tags": ["subsystem:work-management", "difficulty:hard", "category:gotcha"]
  },
  {
    "id": "QRY015",
    "query": "How does Preventive Maintenance scheduling work in Work Management?",
    "expectedKeywords": [["Preventive Maintenance", "PM", "frequency", "work list"]],
    "expectedCount": 1,
    "tags": ["subsystem:work-management", "difficulty:hard", "category:concept"]
  }
]
```

- [ ] **Step 2: Build and validate with ragref's loader**

```bash
npm run build
node -e "import('./dist/eval/queries.js').then(m => { const qs = m.loadGoldQueries('eval/gold-queries-as9.json'); console.log(qs.length + ' queries loaded'); for (const q of qs) console.log('  ' + q.id + ': ' + q.query.slice(0, 50)); })"
```

Expected: `15 queries loaded` with all IDs listed.

- [ ] **Step 3: Commit**

```bash
git add eval/gold-queries-as9.json
git commit -m "feat: port 15 ASrag gold queries to ragref eval format

Converted from path-based matching to keyword-based matching.
Tags encode subsystem, difficulty, and category dimensions."
```

---

## Task 6: Re-ingest with New Config

This task is operational (not code changes). Run from the ragref project root: `/home/guy/devops/playwright/assetsuite/ragref`

- [ ] **Step 1: Build ragref (if not already done)**

```bash
npm run build
```

- [ ] **Step 2: Update config**

Write `~/.config/ragref/config.yaml`:

```yaml
profiles:
  as9-html:
    chunking:
      strategy: auto
    conversion:
      output_format: markdown
    embedding:
      provider: local
      model: all-MiniLM-L6-v2
    summaries:
      enabled: false
```

- [ ] **Step 3: Delete existing DB**

```bash
rm ~/.config/ragref/ragref.db
```

- [ ] **Step 4: Re-ingest all 18 modules**

```bash
AS9_DOCS="/home/guy/devops/playwright/assetsuite/AS9-docs"
for module_dir in "$AS9_DOCS"/modules/*/; do
  module_name=$(basename "$module_dir")
  html_dir="$module_dir/html"
  if [ -d "$html_dir" ]; then
    echo "=== Ingesting $module_name ==="
    node dist/cli/index.js ingest \
      --collection "as9-$module_name" \
      --docs-dir "$html_dir" \
      --profile as9-html \
      --glob "**/*.htm"
  fi
done
```

This will take a while (embedding 4,484+ docs + their chunks). Run in background if needed.

Expected: 18 collections, 4,484 documents, significantly more chunks than before (pages with markdown headers get split).

- [ ] **Step 5: Verify stats**

```bash
node dist/cli/index.js admin stats
```

Expected:
- `collections: 18`
- `documents: 4484`
- `chunks: >4484` (more chunks now due to `auto` splitting)

- [ ] **Step 6: Smoke-test search**

```bash
node dist/cli/index.js search "work order" --limit 3
```

Verify results look reasonable — should now show chunk-level results with breadcrumbs.

---

## Task 7: Run Eval Baseline

- [ ] **Step 1: Run eval**

```bash
node dist/cli/index.js eval run \
  --queries eval/gold-queries-as9.json \
  --results-dir eval/results/
```

Expected: Scoreboard printed with Recall@1, @3, @5, @10 and MRR.

- [ ] **Step 2: Review per-query results**

```bash
node dist/cli/index.js eval run \
  --queries eval/gold-queries-as9.json \
  --json 2>/dev/null | node -e "
    import('fs').then(fs => {
      const data = JSON.parse(fs.readFileSync('/dev/stdin', 'utf8'));
      for (const d of data.details) {
        const hits = d.topResults.filter(r => r.isGold).length;
        const r5 = d.recallAt[5]?.toFixed(2) ?? 'N/A';
        const m = d.mrr.toFixed(2);
        console.log(d.queryId + ': R@5=' + r5 + ' MRR=' + m + ' hits=' + hits);
      }
    });
  "
```

- [ ] **Step 3: Commit eval results**

```bash
git add eval/
git commit -m "feat: baseline eval results — auto chunking + markdown + MiniLM-L6"
```

---

## Task 8 (Optional): Quick Search-Weight Comparison

If time permits, sweep `hybrid_semantic_weight` to see if the default 0.85/0.15 split is optimal:

```bash
node dist/cli/index.js eval compare \
  --queries eval/gold-queries-as9.json \
  --search-overrides "hybrid_semantic_weight=0.7,0.8,0.85,0.9,0.95" \
  --search-overrides "hybrid_keyword_weight=0.3,0.2,0.15,0.1,0.05"
```

This produces a comparison table across 5 weight configurations.
