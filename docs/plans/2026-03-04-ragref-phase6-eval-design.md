# ragref Phase 6: Eval Harness — Design

**Date:** 2026-03-04
**Status:** Approved
**Prior art:** ASrag eval harness (126 tests, 8-config shootout). Superseded by this generic design.

## Overview

Built-in evaluation harness for benchmarking retrieval quality. Users define gold queries with expected keywords, run them against the current DB or sandboxed profiles, and get scored results with dimensional breakdowns. Exposed via CLI and MCP.

**Design principles:**
- Generic — no domain-specific schema coupling
- Content keywords for gold matching — resilient to re-ingest, works across all entity types
- Flexible tag-based dimensions — users define their own breakdown axes
- Persistent sandboxes — profile-keyed by hash, re-ingest only when profile changes
- Pure scoring functions — no DB or embedding dependencies in the scorer
- Monolithic eval module — calls `hybridSearch` directly for speed and type safety

## Gold Query Format

Gold queries are defined in JSON files. Each query has a natural language question, keyword groups that identify correct results, and flexible tags.

```typescript
interface GoldQuery {
  id: string;                    // User-assigned, e.g. "QRY001"
  query: string;                 // Natural language search query
  expectedKeywords: string[][];  // Array of keyword groups — each group is an AND set,
                                 // groups are OR'd. A result matches if ANY group's
                                 // keywords ALL appear in its content.
  expectedCount?: number;        // Optional: how many gold results should exist
  tags?: string[];               // Flexible: "difficulty:hard", "category:flow", etc.
}
```

**Keyword matching logic:** A search result is "gold" if any keyword group fully matches — all keywords in that group appear in the result's title or content (case-insensitive). Multiple groups let you specify alternative acceptable answers:

```json
{
  "id": "QRY001",
  "query": "How to create a work order",
  "expectedKeywords": [
    ["work order", "create", "header"],
    ["work order", "life cycle", "PLAN"]
  ],
  "tags": ["category:flow", "difficulty:easy", "subsystem:work-management"]
}
```

Result matches if it contains ("work order" AND "create" AND "header") OR ("work order" AND "life cycle" AND "PLAN").

**File format:** Array of GoldQuery objects in a JSON file. Path passed via `--queries <path>`. Validated by Zod at load time.

## Scoring Metrics

### Recall@K

What fraction of gold results appear in the top K?

```
Recall@K = |gold results in top K| / |total gold results|
```

Computed for K = 1, 3, 5, 10.

When `expectedCount` is not set, the denominator is the number of results that matched any keyword group. When set, the denominator is `expectedCount` (allowing gold queries where you know there should be N relevant results even if the keyword groups don't enumerate all of them).

### MRR (Mean Reciprocal Rank)

How high does the first gold result rank?

```
MRR = 1 / (position of first gold result)
```

Returns 0 if no gold result found in the result set.

### Aggregation

Both are pure functions: `(rankedResults[], goldMatchFn) → number`. No DB or embedding dependencies.

Per-query scores are averaged into a Scoreboard:

```typescript
interface Scoreboard {
  configName: string;
  queryCount: number;
  recallAt: Record<number, number>;   // { 1: 0.45, 3: 0.67, 5: 0.78, 10: 0.89 }
  mrr: number;
  byTag: Record<string, {             // Dimensional breakdowns by tag prefix
    recallAt5: number;
    mrr: number;
    queryCount: number;
  }>;
  totalRetrievalTimeMs: number;
}
```

The `byTag` breakdown groups by tag prefix — tags like `difficulty:hard`, `difficulty:easy` produce a `difficulty` dimension with `hard` and `easy` rows. Tags without a colon are grouped under a `tags` dimension.

## Eval Runner

### Single Config (`ragref eval run`)

1. Load gold queries from JSON file
2. For each query:
   - Run `hybridSearch` with current config
   - Match results against gold keywords
   - Compute Recall@K and MRR
   - Record retrieval time
3. Aggregate into Scoreboard
4. Save results as timestamped JSON in results dir
5. Print scoreboard to terminal

Search config overrides can be passed via `--search-override key=value` to test tuning changes without modifying the config file.

### Profile-Based Comparison (`ragref eval compare`)

Compares retrieval quality across different ingestion profiles and/or search tuning parameters. Each ingestion profile needs its own DB with separately ingested data — this is where sandboxes come in.

The compare command takes `--docs-dir` and `--collection` (same as `ragref ingest`) plus `--profiles` listing which profiles to compare. Each sandbox gets the same docs ingested with different profiles.

Optionally, `--search-overrides` can vary search parameters across runs (e.g., `sigmoid_steepness=6,8,10`).

## Sandbox Manager

Sandboxes are persistent, profile-keyed DB directories for eval comparison.

```
.eval/
├── sandboxes/
│   ├── <profile-hash-a>/
│   │   └── ragref.db          # Ingested with profile A
│   └── <profile-hash-b>/
│       └── ragref.db          # Ingested with profile B
└── results/
    ├── 2026-03-04T08-30-00_profile-a.json
    └── 2026-03-04T08-31-00_profile-b.json
```

**Sandbox lifecycle:**
1. Hash the profile config → sandbox directory name
2. If sandbox DB exists and profile hash matches → reuse (skip re-ingest)
3. If not → create DB, ingest docs with that profile
4. Swap the DB connection, run eval, collect scoreboard
5. Repeat for each profile
6. Print side-by-side comparison table

The sandbox dir is configurable (defaults to `.eval/sandboxes/`). Sandboxes persist between runs — re-ingest only happens when the profile changes.

For search-tuning-only comparison (no profile variation), no sandbox is needed — the runner loops over search config overrides against the current DB.

## Results Storage

### File Format

Each eval run saves a JSON file with full detail — enough to reproduce the scoreboard without re-running.

```typescript
interface EvalRunResult {
  id: string;                    // Timestamped run ID
  configName: string;            // Profile name or "current"
  timestamp: string;             // ISO 8601
  queryFile: string;             // Path to gold queries used
  searchConfig: SearchConfig;    // Full search config snapshot
  profileName?: string;          // Ingestion profile if sandbox
  profileHash?: string;
  results: QueryResult[];        // Per-query detail
  scoreboard: Scoreboard;        // Aggregated scores
}

interface QueryResult {
  queryId: string;
  query: string;
  tags: string[];
  retrievalTimeMs: number;
  recallAt: Record<number, number>;
  mrr: number;
  topResults: Array<{
    id: string;
    entityType: string;
    score: number;
    isGold: boolean;
    matchedKeywordGroup?: number;  // Which group index matched, if gold
  }>;
}
```

**Results directory:** Defaults to `.eval/results/`. Files named `<timestamp>_<configName>.json`.

### Reporting

Terminal table format:

```
══════════════════════════════════════════════════
  Config: default-profile
  Queries: 30  |  Retrieval: 1.23s
══════════════════════════════════════════════════

  Recall@1    38.9%
  Recall@3    56.7%
  Recall@5    72.3%
  Recall@10   85.0%
  MRR         45.2%

  By difficulty
  ──────────────────────────────────
  easy       85.0%  R@5    62.0%  MRR
  hard       55.0%  R@5    31.0%  MRR

  By category
  ──────────────────────────────────
  flow       78.0%  R@5    50.0%  MRR
  gotcha     45.0%  R@5    28.0%  MRR
```

Comparison mode shows configs side-by-side with the same dimensional breakdowns.

## CLI Commands

```bash
ragref eval run --queries <path> [--collection <name>] [--version <ver>] [--limit <k>]
    [--search-override key=value]...

ragref eval compare --queries <path> --docs-dir <path> --collection <name>
    --profiles <a,b,c> [--search-overrides "key=v1,v2,v3"]

ragref eval report <result-file>
```

## MCP Integration

Three MCP tools, thin wrappers over core functions (same pattern as Phase 5):

| Tool | Description |
|------|-------------|
| `eval_run` | Run eval with queries (inline JSON array or file path), return scoreboard |
| `eval_compare` | Compare configs, return comparison table |
| `eval_report` | Re-render a saved result file |

## Module Structure

```
src/eval/
├── queries.ts          # GoldQuery schema (Zod), loader, keyword matcher
├── scorer.ts           # recallAtK(), mrr() — pure functions
├── runner.ts           # runEval() — orchestrates query→search→score
├── sandbox.ts          # Sandbox DB lifecycle (create, reuse, swap)
├── compare.ts          # Multi-config comparison orchestration
├── report.ts           # formatScoreboard(), formatComparison()
├── results.ts          # Save/load JSON result files
└── __tests__/
    ├── queries.test.ts
    ├── scorer.test.ts
    ├── runner.test.ts
    ├── sandbox.test.ts
    └── report.test.ts

src/cli/eval.ts         # CLI commands (eval run, eval compare, eval report)
src/mcp/tools.ts        # Add eval_run, eval_compare, eval_report handlers
```

**Dependency flow:** `queries.ts` and `scorer.ts` are pure (no DB). `runner.ts` calls `hybridSearch` + `scorer`. `sandbox.ts` manages DB connections. `compare.ts` orchestrates sandboxes + runner. CLI and MCP are thin wrappers.

## Decision Log

| Decision | Status | Context | Rationale |
|----------|--------|---------|-----------|
| Content keywords for gold matching | Accepted | Need matching that survives re-ingest and works for all entity types | Entity IDs break on re-ingest; source paths only work for docs. Keywords are the most resilient approach. |
| Flexible tags instead of structured fields | Accepted | ASrag had hardcoded difficulty/category enums | Tag prefix convention (`difficulty:hard`) gives the same dimensional breakdowns without schema coupling. Users define their own dimensions. |
| Persistent sandbox dir | Accepted | Profile comparison requires separate DBs with different ingested data | Temp DBs would re-ingest every run. Persistent sandboxes keyed by profile hash only re-ingest on profile change. |
| JSON result files | Accepted | Need historical comparison without re-running | DB storage couples eval lifecycle to DB; terminal-only loses history. JSON files are diffable, versionable, portable. |
| Monolithic eval module (direct function calls) | Accepted | Eval needs to swap DB connections, vary search params, run fast | MCP-based eval would add serialization overhead and complicate sandbox management. Direct calls are simpler and faster. |
| Both single + compare commands | Accepted | Matches design doc CLI spec | Single run for quick checks; compare for shootouts. Different workflows, same scoring core. |
| CLI + MCP exposure | Accepted | Agents benefit from benchmarking their own knowledge base quality | MCP tools are thin wrappers. Agents can run eval after bulk ref_add to verify recall improved. |
| Both profile and search-tuning comparison axes | Accepted | Different tuning scenarios | Profile comparison requires sandboxes; search-tuning reuses existing DB. Both are valuable. |
