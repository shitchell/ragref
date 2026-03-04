# ragref Phase 6: Eval Harness — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Built-in evaluation harness for benchmarking retrieval quality — gold queries with keyword matching, Recall@K + MRR scoring, persistent sandboxes for profile comparison, CLI commands, and MCP tools.

**Architecture:** `src/eval/` contains pure scoring functions, a runner that calls `hybridSearch` directly, a sandbox manager that swaps DB connections, and a comparison orchestrator. `src/cli/eval.ts` adds CLI commands. MCP tools are thin wrappers in `src/mcp/tools.ts`. Gold queries are user-defined JSON files validated by Zod.

**Tech Stack:** Existing ragref stack (better-sqlite3, Zod, vitest, Commander.js). No new dependencies.

**Design doc:** `docs/plans/2026-03-04-ragref-phase6-eval-design.md`

**Base SHA:** `a257741` (HEAD of main)

**Current test count:** 368 passing, 1 skipped

---

## Dependency Graph

```
Task 1: Gold query schema + loader + keyword matcher (no deps)
Task 2: Scorer — recallAtK, mrr, computeScoreboard (no deps)
Task 3: Report formatter — formatScoreboard, formatComparison (depends on 2)
Task 4: Results — save/load JSON result files (depends on 2)
Task 5: Eval runner — runEval orchestration (depends on 1, 2, 4)
Task 6: Sandbox manager — create, reuse, swap DBs (no deps)
Task 7: Compare — multi-config comparison (depends on 5, 6)
Task 8: CLI commands — eval run, eval compare, eval report (depends on 3, 5, 7)
Task 9: MCP tools — eval_run, eval_compare, eval_report (depends on 5, 7)
Task 10: Integration test + public API exports (depends on all)
```

Tasks 1, 2, and 6 can run in parallel. Tasks 3 and 4 can parallelize after 2.

---

## Task 1: Gold Query Schema + Loader + Keyword Matcher

**Files:**
- Create: `src/eval/queries.ts`
- Test: `src/eval/__tests__/queries.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/eval/__tests__/queries.test.ts
import { describe, it, expect } from 'vitest';
import { loadGoldQueries, matchesKeywordGroup, isGoldResult, GoldQuerySchema } from '../queries.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('GoldQuerySchema', () => {
  it('validates a well-formed gold query', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'How to create a work order',
      expectedKeywords: [['work order', 'create']],
      tags: ['difficulty:easy'],
    });
    expect(result.success).toBe(true);
  });

  it('rejects missing required fields', () => {
    const result = GoldQuerySchema.safeParse({ id: 'QRY001' });
    expect(result.success).toBe(false);
  });

  it('rejects empty expectedKeywords', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'test',
      expectedKeywords: [],
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty keyword group', () => {
    const result = GoldQuerySchema.safeParse({
      id: 'QRY001',
      query: 'test',
      expectedKeywords: [[]],
    });
    expect(result.success).toBe(false);
  });
});

describe('matchesKeywordGroup', () => {
  it('matches when all keywords present in content', () => {
    expect(matchesKeywordGroup(
      ['work order', 'create'],
      'How to Create a Work Order in the system',
    )).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(matchesKeywordGroup(
      ['WORK ORDER'],
      'work order details',
    )).toBe(true);
  });

  it('fails when any keyword missing', () => {
    expect(matchesKeywordGroup(
      ['work order', 'delete'],
      'How to create a work order',
    )).toBe(false);
  });
});

describe('isGoldResult', () => {
  const query = {
    id: 'QRY001',
    query: 'test',
    expectedKeywords: [
      ['work order', 'create'],
      ['WO', 'new', 'header'],
    ],
  };

  it('matches first keyword group', () => {
    const result = isGoldResult(query, 'Title', 'Steps to create a work order');
    expect(result.isGold).toBe(true);
    expect(result.matchedGroup).toBe(0);
  });

  it('matches second keyword group', () => {
    const result = isGoldResult(query, 'New WO Header', 'Fill in the new WO header fields');
    expect(result.isGold).toBe(true);
    expect(result.matchedGroup).toBe(1);
  });

  it('checks title and content together', () => {
    // "work order" in title, "create" in content
    const result = isGoldResult(query, 'Work Order', 'Steps to create one');
    expect(result.isGold).toBe(true);
  });

  it('returns not gold when no group matches', () => {
    const result = isGoldResult(query, 'Equipment', 'Tag out procedure');
    expect(result.isGold).toBe(false);
    expect(result.matchedGroup).toBeUndefined();
  });
});

describe('loadGoldQueries', () => {
  it('loads and validates a gold query file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'queries.json');
    fs.writeFileSync(filePath, JSON.stringify([
      {
        id: 'QRY001',
        query: 'How to create a work order',
        expectedKeywords: [['work order', 'create']],
        tags: ['difficulty:easy'],
      },
    ]));

    const queries = loadGoldQueries(filePath);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.id).toBe('QRY001');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws on invalid query file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(filePath, JSON.stringify([{ id: 'QRY001' }]));

    expect(() => loadGoldQueries(filePath)).toThrow();

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws on duplicate query IDs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ragref-eval-'));
    const filePath = path.join(tmpDir, 'dup.json');
    fs.writeFileSync(filePath, JSON.stringify([
      { id: 'QRY001', query: 'a', expectedKeywords: [['x']] },
      { id: 'QRY001', query: 'b', expectedKeywords: [['y']] },
    ]));

    expect(() => loadGoldQueries(filePath)).toThrow(/duplicate/i);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/eval/__tests__/queries.test.ts`
Expected: FAIL — modules don't exist yet

**Step 3: Implement**

```typescript
// src/eval/queries.ts
import { z } from 'zod';
import * as fs from 'node:fs';

export const GoldQuerySchema = z.object({
  id: z.string().min(1),
  query: z.string().min(1),
  expectedKeywords: z.array(z.array(z.string().min(1)).min(1)).min(1),
  expectedCount: z.number().int().positive().optional(),
  tags: z.array(z.string()).optional(),
});
export type GoldQuery = z.infer<typeof GoldQuerySchema>;

const GoldQueryArraySchema = z.array(GoldQuerySchema).min(1);

/**
 * Load and validate gold queries from a JSON file.
 * Throws on invalid format or duplicate IDs.
 */
export function loadGoldQueries(filePath: string): GoldQuery[] {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
  const queries = GoldQueryArraySchema.parse(raw);

  // Check for duplicate IDs
  const seen = new Set<string>();
  for (const q of queries) {
    if (seen.has(q.id)) {
      throw new Error(`Duplicate query ID: ${q.id}`);
    }
    seen.add(q.id);
  }

  return queries;
}

/**
 * Check if all keywords in a group appear in the text (case-insensitive).
 */
export function matchesKeywordGroup(keywords: string[], text: string): boolean {
  const lower = text.toLowerCase();
  return keywords.every((kw) => lower.includes(kw.toLowerCase()));
}

/**
 * Check if a search result is a gold match for a query.
 * Combines title + content for matching. Returns which group matched.
 */
export function isGoldResult(
  query: Pick<GoldQuery, 'expectedKeywords'>,
  title: string,
  content: string,
): { isGold: boolean; matchedGroup?: number } {
  const combined = `${title} ${content}`;
  for (let i = 0; i < query.expectedKeywords.length; i++) {
    if (matchesKeywordGroup(query.expectedKeywords[i]!, combined)) {
      return { isGold: true, matchedGroup: i };
    }
  }
  return { isGold: false };
}
```

**Step 4: Run tests to verify they pass**

Run: `npx vitest run src/eval/__tests__/queries.test.ts`
Expected: PASS (all tests)

**Step 5: Run full suite**

Run: `npx vitest run`
Expected: All 368+ tests pass

**Step 6: Commit**

```bash
git add src/eval/queries.ts src/eval/__tests__/queries.test.ts
git commit -m "feat: gold query schema, loader, and keyword matcher"
```

---

## Task 2: Scorer — recallAtK, mrr, computeScoreboard

**Files:**
- Create: `src/eval/scorer.ts`
- Test: `src/eval/__tests__/scorer.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/eval/__tests__/scorer.test.ts
import { describe, it, expect } from 'vitest';
import { recallAtK, mrr, computeScoreboard } from '../scorer.js';
import type { ScoredQueryResult } from '../scorer.js';

describe('recallAtK', () => {
  it('returns 1.0 when all gold results in top K', () => {
    const isGold = [true, false, true, false, false];
    expect(recallAtK(isGold, 5, 2)).toBe(1.0);
  });

  it('returns 0.5 when half of gold results in top K', () => {
    const isGold = [true, false, false, false, true];
    expect(recallAtK(isGold, 3, 2)).toBe(0.5);
  });

  it('returns 0 when no gold results in top K', () => {
    const isGold = [false, false, false, true, true];
    expect(recallAtK(isGold, 3, 2)).toBe(0);
  });

  it('uses expectedCount as denominator when provided', () => {
    const isGold = [true, false, false];
    // 1 found out of expectedCount=3
    expect(recallAtK(isGold, 3, undefined, 3)).toBeCloseTo(1 / 3);
  });

  it('returns 0 when goldCount is 0', () => {
    const isGold = [false, false, false];
    expect(recallAtK(isGold, 3, 0)).toBe(0);
  });
});

describe('mrr', () => {
  it('returns 1.0 when first result is gold', () => {
    expect(mrr([true, false, false])).toBe(1.0);
  });

  it('returns 0.5 when second result is gold', () => {
    expect(mrr([false, true, false])).toBe(0.5);
  });

  it('returns 0 when no gold results', () => {
    expect(mrr([false, false, false])).toBe(0);
  });

  it('returns reciprocal of first gold position', () => {
    expect(mrr([false, false, false, true, true])).toBeCloseTo(1 / 4);
  });
});

describe('computeScoreboard', () => {
  const results: ScoredQueryResult[] = [
    {
      queryId: 'QRY001',
      query: 'test 1',
      tags: ['difficulty:easy', 'category:flow'],
      retrievalTimeMs: 50,
      goldFlags: [true, false, true, false, false, false, false, false, false, false],
      goldCount: 2,
    },
    {
      queryId: 'QRY002',
      query: 'test 2',
      tags: ['difficulty:hard', 'category:flow'],
      retrievalTimeMs: 75,
      goldFlags: [false, false, false, false, false, false, false, false, false, false],
      goldCount: 1,
    },
  ];

  it('computes overall recall and mrr', () => {
    const board = computeScoreboard('test-config', results);
    expect(board.queryCount).toBe(2);
    expect(board.recallAt[1]).toBeCloseTo((1 / 2 + 0) / 2);
    expect(board.mrr).toBeCloseTo((1.0 + 0) / 2);
  });

  it('breaks down by tag prefix', () => {
    const board = computeScoreboard('test-config', results);
    expect(board.byTag['difficulty:easy']).toBeDefined();
    expect(board.byTag['difficulty:hard']).toBeDefined();
    expect(board.byTag['category:flow']).toBeDefined();
    expect(board.byTag['difficulty:easy']!.queryCount).toBe(1);
    expect(board.byTag['category:flow']!.queryCount).toBe(2);
  });

  it('sums retrieval time', () => {
    const board = computeScoreboard('test-config', results);
    expect(board.totalRetrievalTimeMs).toBe(125);
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/eval/__tests__/scorer.test.ts`
Expected: FAIL

**Step 3: Implement**

```typescript
// src/eval/scorer.ts

export interface ScoredQueryResult {
  queryId: string;
  query: string;
  tags: string[];
  retrievalTimeMs: number;
  goldFlags: boolean[];     // isGold for each result in ranked order
  goldCount: number;        // Total gold results (denominator for recall)
  expectedCount?: number;   // Override denominator if set on query
}

export interface TagBreakdown {
  recallAt5: number;
  mrr: number;
  queryCount: number;
}

export interface Scoreboard {
  configName: string;
  queryCount: number;
  recallAt: Record<number, number>;
  mrr: number;
  byTag: Record<string, TagBreakdown>;
  totalRetrievalTimeMs: number;
}

const K_VALUES = [1, 3, 5, 10] as const;

/**
 * Recall@K: fraction of gold results found in top K.
 * goldCount is the denominator — total expected gold results.
 * If expectedCount is provided, use it as denominator instead.
 */
export function recallAtK(
  goldFlags: boolean[],
  k: number,
  goldCount: number | undefined,
  expectedCount?: number,
): number {
  const denominator = expectedCount ?? goldCount ?? 0;
  if (denominator === 0) return 0;
  const topK = goldFlags.slice(0, k);
  const found = topK.filter(Boolean).length;
  return found / denominator;
}

/**
 * Mean Reciprocal Rank: 1 / position of first gold result.
 * Returns 0 if no gold result found.
 */
export function mrr(goldFlags: boolean[]): number {
  const idx = goldFlags.indexOf(true);
  if (idx === -1) return 0;
  return 1 / (idx + 1);
}

/**
 * Aggregate per-query results into a scoreboard with dimensional breakdowns.
 */
export function computeScoreboard(
  configName: string,
  results: ScoredQueryResult[],
): Scoreboard {
  const queryCount = results.length;
  if (queryCount === 0) {
    return {
      configName,
      queryCount: 0,
      recallAt: Object.fromEntries(K_VALUES.map((k) => [k, 0])),
      mrr: 0,
      byTag: {},
      totalRetrievalTimeMs: 0,
    };
  }

  // Per-query scores
  const perQuery = results.map((r) => ({
    recallAt: Object.fromEntries(
      K_VALUES.map((k) => [k, recallAtK(r.goldFlags, k, r.goldCount, r.expectedCount)]),
    ),
    mrr: mrr(r.goldFlags),
    tags: r.tags,
    retrievalTimeMs: r.retrievalTimeMs,
  }));

  // Overall averages
  const recallAt: Record<number, number> = {};
  for (const k of K_VALUES) {
    recallAt[k] = perQuery.reduce((sum, q) => sum + (q.recallAt[k] ?? 0), 0) / queryCount;
  }
  const avgMrr = perQuery.reduce((sum, q) => sum + q.mrr, 0) / queryCount;
  const totalTime = perQuery.reduce((sum, q) => sum + q.retrievalTimeMs, 0);

  // Tag breakdowns — group by each tag value
  const tagGroups = new Map<string, { recallAt5Sum: number; mrrSum: number; count: number }>();
  for (const q of perQuery) {
    for (const tag of q.tags ?? []) {
      const group = tagGroups.get(tag) ?? { recallAt5Sum: 0, mrrSum: 0, count: 0 };
      group.recallAt5Sum += q.recallAt[5] ?? 0;
      group.mrrSum += q.mrr;
      group.count += 1;
      tagGroups.set(tag, group);
    }
  }

  const byTag: Record<string, TagBreakdown> = {};
  for (const [tag, group] of tagGroups) {
    byTag[tag] = {
      recallAt5: group.recallAt5Sum / group.count,
      mrr: group.mrrSum / group.count,
      queryCount: group.count,
    };
  }

  return { configName, queryCount, recallAt, mrr: avgMrr, byTag, totalRetrievalTimeMs: totalTime };
}
```

**Step 4: Run tests**

Run: `npx vitest run src/eval/__tests__/scorer.test.ts`
Expected: PASS

**Step 5: Run full suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 6: Commit**

```bash
git add src/eval/scorer.ts src/eval/__tests__/scorer.test.ts
git commit -m "feat: eval scorer — recallAtK, mrr, computeScoreboard with tag breakdowns"
```

---

## Task 3: Report Formatter

**Files:**
- Create: `src/eval/report.ts`
- Test: `src/eval/__tests__/report.test.ts`

**Step 1: Write the failing tests**

```typescript
// src/eval/__tests__/report.test.ts
import { describe, it, expect } from 'vitest';
import { formatScoreboard, formatComparison } from '../report.js';
import type { Scoreboard } from '../scorer.js';

const board: Scoreboard = {
  configName: 'test-config',
  queryCount: 10,
  recallAt: { 1: 0.4, 3: 0.6, 5: 0.75, 10: 0.9 },
  mrr: 0.52,
  byTag: {
    'difficulty:easy': { recallAt5: 0.85, mrr: 0.7, queryCount: 5 },
    'difficulty:hard': { recallAt5: 0.65, mrr: 0.34, queryCount: 5 },
  },
  totalRetrievalTimeMs: 1234,
};

describe('formatScoreboard', () => {
  it('includes config name and query count', () => {
    const output = formatScoreboard(board);
    expect(output).toContain('test-config');
    expect(output).toContain('10');
  });

  it('includes recall at all K values', () => {
    const output = formatScoreboard(board);
    expect(output).toContain('Recall@1');
    expect(output).toContain('Recall@5');
    expect(output).toContain('Recall@10');
    expect(output).toContain('40.0%');
    expect(output).toContain('75.0%');
  });

  it('includes MRR', () => {
    const output = formatScoreboard(board);
    expect(output).toContain('MRR');
    expect(output).toContain('52.0%');
  });

  it('includes tag breakdowns grouped by prefix', () => {
    const output = formatScoreboard(board);
    expect(output).toContain('difficulty');
    expect(output).toContain('easy');
    expect(output).toContain('hard');
  });

  it('includes retrieval time', () => {
    const output = formatScoreboard(board);
    expect(output).toContain('1.23');
  });
});

describe('formatComparison', () => {
  const board2: Scoreboard = {
    ...board,
    configName: 'other-config',
    recallAt: { 1: 0.5, 3: 0.7, 5: 0.85, 10: 0.95 },
    mrr: 0.62,
  };

  it('shows both configs side by side', () => {
    const output = formatComparison([board, board2]);
    expect(output).toContain('test-config');
    expect(output).toContain('other-config');
  });

  it('includes recall and mrr for each config', () => {
    const output = formatComparison([board, board2]);
    expect(output).toContain('40.0%');
    expect(output).toContain('50.0%');
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/eval/__tests__/report.test.ts`
Expected: FAIL

**Step 3: Implement**

Create `src/eval/report.ts` with:
- `formatScoreboard(board: Scoreboard): string` — formats a single scoreboard as a terminal table. Shows overall metrics, then groups tags by prefix (everything before `:`) with the value (after `:`) as the row label.
- `formatComparison(boards: Scoreboard[]): string` — side-by-side table of multiple scoreboards showing Recall@1, @3, @5, @10, MRR for each config.
- Use fixed-width string formatting. No external dependencies (just string manipulation).
- Group tags by prefix: `difficulty:easy` → prefix `difficulty`, value `easy`. Tags without `:` go under a `tags` group.

**Step 4: Run tests + full suite**

**Step 5: Commit**

```bash
git add src/eval/report.ts src/eval/__tests__/report.test.ts
git commit -m "feat: eval report formatter — scoreboard and comparison tables"
```

---

## Task 4: Results — Save/Load JSON

**Files:**
- Create: `src/eval/results.ts`
- Test: `src/eval/__tests__/results.test.ts`

**Step 1: Write the failing tests**

Test round-trip: `saveResult` writes JSON, `loadResult` reads it back. Test `listResults` finds files in the directory. Test file naming convention (`<timestamp>_<configName>.json`).

**Step 2: Implement**

```typescript
// src/eval/results.ts
import { z } from 'zod';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Scoreboard } from './scorer.js';

export interface QueryResultDetail {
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
    matchedKeywordGroup?: number;
  }>;
}

export interface EvalRunResult {
  id: string;
  configName: string;
  timestamp: string;
  queryFile: string;
  searchConfig: Record<string, unknown>;
  profileName?: string;
  profileHash?: string;
  results: QueryResultDetail[];
  scoreboard: Scoreboard;
}

/**
 * Save eval results to a JSON file. Creates the results directory if needed.
 * Returns the file path.
 */
export function saveResult(result: EvalRunResult, resultsDir: string): string {
  fs.mkdirSync(resultsDir, { recursive: true });
  const safeName = result.configName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${result.timestamp.replace(/[:.]/g, '-')}_${safeName}.json`;
  const filePath = path.join(resultsDir, fileName);
  fs.writeFileSync(filePath, JSON.stringify(result, null, 2));
  return filePath;
}

/**
 * Load an eval result from a JSON file.
 */
export function loadResult(filePath: string): EvalRunResult {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
  // Basic shape validation — trust the structure since we wrote it
  return raw as EvalRunResult;
}

/**
 * List all result files in a directory, sorted by timestamp (newest first).
 */
export function listResults(resultsDir: string): string[] {
  if (!fs.existsSync(resultsDir)) return [];
  return fs.readdirSync(resultsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .map((f) => path.join(resultsDir, f));
}
```

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/eval/results.ts src/eval/__tests__/results.test.ts
git commit -m "feat: eval result save/load — JSON file persistence"
```

---

## Task 5: Eval Runner

**Files:**
- Create: `src/eval/runner.ts`
- Test: `src/eval/__tests__/runner.test.ts`

**Step 1: Write the failing tests**

Tests need a real DB with ingested docs. Use the standard temp DB pattern:

```typescript
// Create temp DB, ingest a doc about "work order completion",
// create a gold query with keywords ["work order", "completion"],
// run eval, verify:
// - results array has one entry per query
// - gold result is found (recall > 0)
// - scoreboard has correct queryCount
// - retrieval time is recorded
```

Also test with a query that should NOT match (keywords not in any doc) — verify recall is 0.

**Step 2: Implement**

```typescript
// src/eval/runner.ts
import { hybridSearch } from '../core/search/hybrid.js';
import { isGoldResult } from './queries.js';
import { computeScoreboard } from './scorer.js';
import { saveResult } from './results.js';
import type { GoldQuery } from './queries.js';
import type { SearchConfig, DisplayConfig } from '../config/schema.js';
import type { ScoredQueryResult, Scoreboard } from './scorer.js';
import type { QueryResultDetail, EvalRunResult } from './results.js';

export interface RunEvalOptions {
  queries: GoldQuery[];
  searchConfig: SearchConfig;
  displayConfig: DisplayConfig;
  configName?: string;
  collectionFilter?: string;
  queryVersion?: string;
  limit?: number;
  resultsDir?: string;
  queryFile?: string;
}

export interface RunEvalResult {
  scoreboard: Scoreboard;
  details: QueryResultDetail[];
  savedPath?: string;
}

/**
 * Run evaluation: execute each gold query, score results, aggregate.
 */
export async function runEval(options: RunEvalOptions): Promise<RunEvalResult> {
  const {
    queries,
    searchConfig,
    displayConfig,
    configName = 'current',
    limit = 10,
  } = options;

  const scoredResults: ScoredQueryResult[] = [];
  const details: QueryResultDetail[] = [];

  for (const query of queries) {
    const start = performance.now();
    const results = await hybridSearch({
      query: query.query,
      limit,
      searchConfig,
      displayConfig,
      collectionFilter: options.collectionFilter,
      queryVersion: options.queryVersion,
    });
    const retrievalTimeMs = performance.now() - start;

    // Score each result against gold keywords
    const topResults = results.map((r) => {
      const match = isGoldResult(query, r.title, r.preview);
      return {
        id: r.id,
        entityType: r.entityType,
        score: r.score,
        isGold: match.isGold,
        matchedKeywordGroup: match.matchedGroup,
      };
    });

    const goldFlags = topResults.map((r) => r.isGold);
    const goldCount = query.expectedCount ?? goldFlags.filter(Boolean).length;

    scoredResults.push({
      queryId: query.id,
      query: query.query,
      tags: query.tags ?? [],
      retrievalTimeMs,
      goldFlags,
      goldCount,
    });

    details.push({
      queryId: query.id,
      query: query.query,
      tags: query.tags ?? [],
      retrievalTimeMs,
      recallAt: Object.fromEntries(
        [1, 3, 5, 10].map((k) => {
          const { recallAtK } = await import('./scorer.js');
          return [k, recallAtK(goldFlags, k, goldCount, query.expectedCount)];
        }),
      ),
      mrr: (await import('./scorer.js')).mrr(goldFlags),
      topResults,
    });
  }

  const scoreboard = computeScoreboard(configName, scoredResults);

  // Save results if resultsDir provided
  let savedPath: string | undefined;
  if (options.resultsDir !== undefined) {
    const evalResult: EvalRunResult = {
      id: new Date().toISOString(),
      configName,
      timestamp: new Date().toISOString(),
      queryFile: options.queryFile ?? 'inline',
      searchConfig: searchConfig as unknown as Record<string, unknown>,
      results: details,
      scoreboard,
    };
    savedPath = saveResult(evalResult, options.resultsDir);
  }

  return { scoreboard, details, savedPath };
}
```

**Important note for implementer:** The dynamic `await import('./scorer.js')` in the loop is ugly. Instead, import `recallAtK` and `mrr` statically at the top and compute the per-query scores inline. The plan shows the intent; the implementer should use static imports.

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/eval/runner.ts src/eval/__tests__/runner.test.ts
git commit -m "feat: eval runner — query execution, scoring, result persistence"
```

---

## Task 6: Sandbox Manager

**Files:**
- Create: `src/eval/sandbox.ts`
- Test: `src/eval/__tests__/sandbox.test.ts`

**Step 1: Write the failing tests**

Test sandbox lifecycle:
1. Create a sandbox for a given profile hash → directory created with DB
2. Check if sandbox exists → returns true for created, false for unknown hash
3. Reuse existing sandbox → no re-creation
4. Swap to sandbox DB → `getDatabase()` returns the sandbox DB
5. Restore original DB → back to main DB

**Step 2: Implement**

```typescript
// src/eval/sandbox.ts
import { createDatabase, closeDatabase, getDatabase } from '../core/db/connection.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SandboxInfo {
  profileHash: string;
  dbPath: string;
  exists: boolean;
}

const DEFAULT_SANDBOX_DIR = '.eval/sandboxes';

/**
 * Get the sandbox directory path for a profile hash.
 */
export function getSandboxPath(profileHash: string, sandboxDir?: string): string {
  return path.join(sandboxDir ?? DEFAULT_SANDBOX_DIR, profileHash);
}

/**
 * Check if a sandbox DB exists for a given profile hash.
 */
export function sandboxExists(profileHash: string, sandboxDir?: string): boolean {
  const dir = getSandboxPath(profileHash, sandboxDir);
  return fs.existsSync(path.join(dir, 'ragref.db'));
}

/**
 * Create a sandbox DB for a profile hash. Returns the DB path.
 * Does NOT initialize or ingest — caller must do that.
 */
export function createSandbox(profileHash: string, sandboxDir?: string): string {
  const dir = getSandboxPath(profileHash, sandboxDir);
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'ragref.db');
  return dbPath;
}

/**
 * Swap the active DB connection to a sandbox DB.
 * Returns a restore function that swaps back to the original DB.
 */
export function swapToSandbox(
  sandboxDbPath: string,
  dimensions: number,
): { restore: (originalDbPath: string, dimensions: number) => void } {
  closeDatabase();
  createDatabase(sandboxDbPath, { dimensions });
  return {
    restore: (originalDbPath: string, dims: number) => {
      closeDatabase();
      createDatabase(originalDbPath, { dimensions: dims });
    },
  };
}
```

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/eval/sandbox.ts src/eval/__tests__/sandbox.test.ts
git commit -m "feat: eval sandbox manager — create, check, swap DB connections"
```

---

## Task 7: Compare — Multi-Config Comparison

**Files:**
- Create: `src/eval/compare.ts`
- Test: `src/eval/__tests__/compare.test.ts`

**Step 1: Write the failing tests**

Test the comparison orchestrator:
1. Compare two search config overrides against the same DB (no sandboxes needed)
2. Verify it returns an array of scoreboards
3. Verify each scoreboard has the correct configName

For profile-based comparison (with sandboxes), write a test that:
1. Creates a temp docs dir with a markdown file
2. Compares two profiles (e.g., `single` vs `headers` chunking)
3. Verifies two scoreboards returned with different config names

**Step 2: Implement**

```typescript
// src/eval/compare.ts
import { runEval } from './runner.js';
import { createSandbox, sandboxExists, swapToSandbox, getSandboxPath } from './sandbox.js';
import { ingestDirectory } from '../core/ingest/pipeline.js';
import { hashProfile, resolveProfile } from '../config/profiles.js';
import type { GoldQuery } from './queries.js';
import type { Scoreboard } from './scorer.js';
import type { RagrefConfig, SearchConfig, DisplayConfig, Profile } from '../config/schema.js';

export interface CompareOptions {
  queries: GoldQuery[];
  config: RagrefConfig;
  // Profile-based comparison
  profiles?: string[];         // Profile names to compare
  docsDir?: string;            // Required for profile comparison (need to ingest)
  collectionName?: string;     // Collection for ingest
  // Search-tuning comparison
  searchOverrides?: Array<{ name: string; overrides: Partial<SearchConfig> }>;
  // Common
  limit?: number;
  queryVersion?: string;
  sandboxDir?: string;
  resultsDir?: string;
  queryFile?: string;
}

export interface CompareResult {
  scoreboards: Scoreboard[];
}

/**
 * Run comparison across multiple configs.
 * Supports profile-based (with sandboxes) and search-tuning (same DB) comparison.
 */
export async function runCompare(options: CompareOptions): Promise<CompareResult> {
  // ... orchestration logic:
  // For each profile: check sandbox, create+ingest if needed, swap DB, runEval, restore
  // For each search override: runEval with modified searchConfig
  // Collect scoreboards and return
}
```

The implementer should read `src/core/db/connection.ts` to understand the DB path tracking (for restore). The `getDatabase().name` property gives the current DB path.

**Step 3: Run tests + full suite**

**Step 4: Commit**

```bash
git add src/eval/compare.ts src/eval/__tests__/compare.test.ts
git commit -m "feat: eval compare — multi-config comparison with sandboxes"
```

---

## Task 8: CLI Commands

**Files:**
- Create: `src/cli/eval.ts`
- Modify: `src/cli/index.ts` (add eval command)
- Modify: `.gitignore` (add `.eval/`)

**Step 1: Implement CLI commands**

Follow the existing CLI pattern in `src/cli/`. Create a `Command` with three subcommands:

```bash
ragref eval run --queries <path> [--collection <name>] [--version <ver>] [--limit <k>]
    [--search-override key=value]... [--results-dir <path>]

ragref eval compare --queries <path> --docs-dir <path> --collection <name>
    --profiles <a,b,c> [--search-overrides "key=v1,v2,v3"]
    [--sandbox-dir <path>] [--results-dir <path>]

ragref eval report <result-file>
```

Each command:
1. Loads gold queries from `--queries`
2. Calls the appropriate core function (`runEval`, `runCompare`, `loadResult`)
3. Formats and prints the scoreboard via `formatScoreboard` / `formatComparison`

**Step 2: Wire into CLI index**

In `src/cli/index.ts`, add:
```typescript
import { evalCommand } from './eval.js';
program.addCommand(evalCommand);
```

**Step 3: Add `.eval/` to `.gitignore`**

```
.eval/
```

**Step 4: Verify it compiles**

Run: `npx tsc --noEmit`

**Step 5: Commit**

```bash
git add src/cli/eval.ts src/cli/index.ts .gitignore
git commit -m "feat: eval CLI — ragref eval run, compare, report"
```

---

## Task 9: MCP Tools

**Files:**
- Modify: `src/mcp/tools.ts` (add eval tool handlers + registration)
- Modify: `src/mcp/__tests__/tools.test.ts` (add eval tests)
- Modify: `src/mcp/index.ts` (register eval tools)

**Step 1: Add eval tool handlers**

Follow the Phase 5 pattern — standalone handler functions:

- `handleEvalRun(params, config)` — wraps `runEval()`. Params: `queries` (inline JSON array or file path string), `collection?`, `version?`, `limit?`, `searchOverrides?`. Returns scoreboard as JSON.
- `handleEvalCompare(params, config)` — wraps `runCompare()`. Returns comparison scoreboards as JSON.
- `handleEvalReport(params)` — wraps `loadResult()` + `formatScoreboard()`. Returns formatted text.

Add `registerEvalTools(server, config)` function.

**Step 2: Add tests**

Test `handleEvalRun` with a temp DB + ingested doc + inline gold query. Verify scoreboard returned.

**Step 3: Wire into MCP**

In `src/mcp/index.ts`:
```typescript
import { registerEvalTools } from './tools.js';
registerEvalTools(server, config);
```

**Step 4: Run tests + full suite + tsc**

**Step 5: Commit**

```bash
git add src/mcp/tools.ts src/mcp/__tests__/tools.test.ts src/mcp/index.ts
git commit -m "feat: MCP eval tools — eval_run, eval_compare, eval_report"
```

---

## Task 10: Integration Test + Public API Exports

**Files:**
- Create: `src/__tests__/e2e-phase6-eval.test.ts`
- Modify: `src/index.ts` (add eval exports)

**Step 1: Write E2E test**

Full lifecycle:
1. Create temp DB, ingest docs about "vibration analysis" and "work orders"
2. Create gold queries with keywords matching the docs
3. Run `runEval` — verify recall > 0 for matching queries, recall = 0 for non-matching
4. Verify result saved to JSON
5. Load saved result, verify round-trip
6. Run `runCompare` with two search config overrides
7. Verify comparison returns two scoreboards
8. Format scoreboard and comparison, verify non-empty strings

**Step 2: Add public exports**

Add to `src/index.ts`:
```typescript
// Eval (Phase 6)
export { loadGoldQueries, matchesKeywordGroup, isGoldResult } from './eval/queries.js';
export type { GoldQuery } from './eval/queries.js';
export { recallAtK, mrr, computeScoreboard } from './eval/scorer.js';
export type { ScoredQueryResult, Scoreboard, TagBreakdown } from './eval/scorer.js';
export { runEval } from './eval/runner.js';
export type { RunEvalOptions, RunEvalResult } from './eval/runner.js';
export { runCompare } from './eval/compare.js';
export type { CompareOptions, CompareResult } from './eval/compare.js';
export { saveResult, loadResult, listResults } from './eval/results.js';
export type { EvalRunResult, QueryResultDetail } from './eval/results.js';
export { formatScoreboard, formatComparison } from './eval/report.js';
export { createSandbox, sandboxExists, swapToSandbox, getSandboxPath } from './eval/sandbox.js';
```

**Step 3: Run full suite + tsc**

Run: `npx vitest run && npx tsc --noEmit`
Expected: All tests pass

**Step 4: Commit**

```bash
git add src/__tests__/e2e-phase6-eval.test.ts src/index.ts
git commit -m "test: Phase 6 eval E2E test + public API exports"
```

---

## Summary

| Task | New tests | Description | Commit message |
|------|-----------|-------------|----------------|
| 1 | ~12 | Gold query schema, loader, keyword matcher | `feat: gold query schema, loader, and keyword matcher` |
| 2 | ~8 | Scorer — recallAtK, mrr, computeScoreboard | `feat: eval scorer — recallAtK, mrr, computeScoreboard` |
| 3 | ~6 | Report formatter | `feat: eval report formatter — scoreboard and comparison tables` |
| 4 | ~4 | Results save/load JSON | `feat: eval result save/load — JSON file persistence` |
| 5 | ~4 | Eval runner | `feat: eval runner — query execution, scoring, result persistence` |
| 6 | ~5 | Sandbox manager | `feat: eval sandbox manager — create, check, swap DB connections` |
| 7 | ~4 | Compare orchestrator | `feat: eval compare — multi-config comparison with sandboxes` |
| 8 | 0 | CLI commands | `feat: eval CLI — ragref eval run, compare, report` |
| 9 | ~3 | MCP tools | `feat: MCP eval tools — eval_run, eval_compare, eval_report` |
| 10 | ~1 | E2E + exports | `test: Phase 6 eval E2E test + public API exports` |

Expected final test count: ~415+ (368 current + ~47 new)
