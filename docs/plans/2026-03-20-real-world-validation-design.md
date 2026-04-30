# Real-World Validation: AS9 Docs Ingestion & Eval

**Date:** 2026-03-20
**Status:** Accepted

## Goal

Load the AS9 documentation corpus into ragref with proper chunking, port the existing gold queries from ASrag, and run the eval harness to get baseline Recall@K and MRR scores. This validates ragref against real-world data for the first time.

## Context

- ragref has all 6 phases complete (458 tests passing)
- 4,484 HTML pages are already ingested with `single` chunking and `plain` conversion — effectively no chunking (1 chunk = 1 doc)
- ASrag has 15 hand-crafted gold queries covering 6 subsystems
- The `model` field in `EmbeddingConfig` exists but is not wired through to `LocalEmbeddingProvider` — it's ignored
- Sticking with `all-MiniLM-L6-v2` (384 dims) for now, but fixing the plumbing so future model swaps are config-only

## Step 1: Wire Up the `model` Config Field

### Problem

`LocalEmbeddingProvider` hardcodes `Xenova/all-MiniLM-L6-v2` and `384` dimensions. The config schema has a `model` field that is never read. Every CLI callsite hardcodes `{ dimensions: 384 }`.

### Changes

1. **`EmbeddingProvider` interface** — no change needed (already has `modelId` and `dimensions`)

2. **`createEmbeddingProvider(name, config)`** — accept `EmbeddingConfig` as second parameter, pass it to provider constructors

3. **`LocalEmbeddingProvider`** — accept model name in constructor, look up HuggingFace model ID and dimensions from a static registry:
   ```typescript
   const LOCAL_MODELS: Record<string, { hfId: string; dimensions: number }> = {
     'all-MiniLM-L6-v2': { hfId: 'Xenova/all-MiniLM-L6-v2', dimensions: 384 },
     // Future models added here as config-only changes
   };
   ```
   Constructor validates the model name against the registry. `modelId` and `dimensions` become dynamic.

4. **Pipeline singleton** — the module-level `pipelineInstance` must be invalidated if the model changes. Add model ID tracking to the singleton logic.

5. **CLI callsites** — replace hardcoded `{ dimensions: 384 }` with dimensions read from the resolved embedding provider:
   - `src/cli/ingest.ts` — create provider first, use `provider.dimensions`
   - `src/cli/admin.ts` — same pattern in `ensureDb()`, `init`, `stats`, `re-summarize`, `re-embed`
   - `src/cli/search.ts` — same
   - `src/cli/eval.ts` — same
   - `src/eval/compare.ts` — `DEFAULT_DIMENSIONS` becomes dynamic

6. **`createDatabase()`** — no changes needed (already accepts `dimensions` param)

7. **Tests** — update any test files that hardcode `dimensions: 384` to use the provider's dimensions. For unit tests that don't need a real provider, 384 is fine as a test constant.

### Non-goals

- Adding new models (Ollama, bge-small, etc.) — that's future work
- Changing the OpenAI stub — it already has its own hardcoded values, same pattern applies later

## Step 2: Re-ingest with Better Settings

### Delete existing DB

Nuke `~/.config/ragref/ragref.db` and re-ingest from scratch. Mixing old `single`-chunked data with new `auto`-chunked data would create inconsistent results.

### Config changes

Update `~/.config/ragref/config.yaml`:

```yaml
profiles:
  as9-html:
    chunking:
      strategy: auto          # was: single
    conversion:
      output_format: markdown  # was: plain (preserves ## headers for chunker)
    embedding:
      provider: local
      model: all-MiniLM-L6-v2
    summaries:
      enabled: false
```

**Rationale:**
- `auto` detects document structure: uses `headers` strategy when ≥3 headers found, `fixed` for long unstructured docs, `single` for short pages. Best of all worlds.
- `markdown` output preserves `##`/`###` markers from HTML conversion, which `auto` needs to detect headers for splitting.

### Ingest all 18 modules

Run ingest per-module to maintain the 18 separate collections (mirrors subsystem structure, useful for filtering):

```bash
for module in modules/*/; do
  name="as9-$(basename $module)"
  ragref ingest --collection "$name" --docs-dir "AS9-docs/$module/html" --profile as9-html
done
```

### Expected outcome

- Same 4,484 documents
- Significantly more chunks (pages with headers get split into focused sections)
- Dual embeddings: doc-level + chunk-level per document

## Step 3: Port Gold Queries

Convert the 15 ASrag queries from `ASrag/gold-queries/queries.json` to ragref's format.

### Schema mapping

| ASrag field | ragref field | Transformation |
|---|---|---|
| `id` | `id` | Keep as-is (QRY001–QRY015) |
| `query` | `query` | Keep as-is |
| `goldChunkKeywords` | `expectedKeywords` | Wrap as single AND group: `[["kw1", "kw2", ...]]` |
| `goldDocPaths` | *(dropped)* | ragref uses keyword matching, not path matching |
| `subsystem` | `tags[]` | `"subsystem:work-management"` |
| `difficulty` | `tags[]` | `"difficulty:easy"` |
| `category` | `tags[]` | `"category:flow"` |
| `goldDocPaths.length` | `expectedCount` | How many distinct docs should match |

### Output

`ragref/eval/gold-queries-as9.json`

## Step 4: Run Eval Baseline

```bash
ragref eval run \
  --queries eval/gold-queries-as9.json \
  --results-dir eval/results/
```

This gives us:
- **Recall@K** at K=1, 3, 5, 10
- **MRR** (Mean Reciprocal Rank)
- Per-query breakdown with tag-based grouping (by subsystem, difficulty, category)

### Success criteria

No specific score target — this is the baseline. The point is to have numbers we can compare against when tuning search weights, chunking strategies, or embedding models later.

## Architecture Decisions

### Why nuke the DB instead of re-ingest in place?

Ragref's ingest pipeline skips files with matching content hashes. Since the HTML files haven't changed, it would skip everything. We need a clean slate to get new chunks from the new chunking strategy.

### Why `markdown` output format?

The `auto` chunking strategy detects `##` and `###` headers to decide between `headers` and `fixed` strategies. With `plain` output, the HTML converter strips all markdown markers — the chunker sees flat text and falls back to `fixed` or `single`. With `markdown`, headers survive conversion and the chunker can split on them.

### Why keep 18 collections?

Matches the AS9 subsystem structure. Allows per-subsystem eval filtering (`--collection as9-work-management`). The alternative (single `as9` collection) loses this granularity.

### Why `expectedCount` from `goldDocPaths.length`?

The old gold queries specified exact document paths. While ragref doesn't match on paths, the count of expected docs is still useful for Recall@K scoring — it tells the scorer "there are N relevant results for this query."
