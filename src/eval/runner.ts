// src/eval/runner.ts

import { hybridSearch } from '../core/search/hybrid.js';
import { getDatabase } from '../core/db/connection.js';
import { isGoldResult } from './queries.js';
import { recallAtK, mrr, computeScoreboard } from './scorer.js';
import { saveResult } from './results.js';
import type { GoldQuery } from './queries.js';
import type { ScoredQueryResult } from './scorer.js';
import type { QueryResultDetail, EvalRunResult } from './results.js';
import type { SearchConfig, DisplayConfig } from '../config/schema.js';
import type { SearchResult } from '../core/search/hybrid.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
  scoreboard: import('./scorer.js').Scoreboard;
  details: QueryResultDetail[];
  savedPath?: string;
}

// ---------------------------------------------------------------------------
// K values for per-query recall computation
// ---------------------------------------------------------------------------

const K_VALUES = [1, 3, 5, 10] as const;

// ---------------------------------------------------------------------------
// Content fetcher — retrieves full content from DB for gold matching
// ---------------------------------------------------------------------------

/**
 * Fetch the full content for a search result from the database.
 * Returns the content string used for gold keyword matching.
 */
function fetchResultContent(result: SearchResult): string {
  const db = getDatabase();
  switch (result.entityType) {
    case 'doc': {
      const row = db
        .prepare('SELECT content FROM documents WHERE id = ?')
        .get(result.id) as { content: string } | undefined;
      return row?.content ?? '';
    }
    case 'chunk': {
      const row = db
        .prepare('SELECT content FROM chunks WHERE id = ?')
        .get(result.id) as { content: string } | undefined;
      return row?.content ?? '';
    }
    case 'ref': {
      const row = db
        .prepare('SELECT content FROM refs WHERE id = ?')
        .get(result.id) as { content: string } | undefined;
      return row?.content ?? '';
    }
    case 'example': {
      const row = db
        .prepare('SELECT content FROM examples WHERE id = ?')
        .get(result.id) as { content: string } | undefined;
      return row?.content ?? '';
    }
  }
}

// ---------------------------------------------------------------------------
// runEval
// ---------------------------------------------------------------------------

/**
 * Run evaluation against gold queries.
 *
 * For each gold query:
 *   1. Runs hybridSearch with the provided config
 *   2. Scores each result with isGoldResult (keyword matching against full content)
 *   3. Records timing
 *
 * Aggregates into a scoreboard via computeScoreboard.
 * Optionally saves results to JSON when resultsDir is provided.
 */
export async function runEval(options: RunEvalOptions): Promise<RunEvalResult> {
  const {
    queries,
    searchConfig,
    displayConfig,
    configName = 'default',
    collectionFilter,
    queryVersion,
    limit = searchConfig.default_limit,
    resultsDir,
    queryFile,
  } = options;

  const scoredResults: ScoredQueryResult[] = [];
  const details: QueryResultDetail[] = [];

  for (const query of queries) {
    const startMs = performance.now();

    const searchResults = await hybridSearch({
      query: query.query,
      limit,
      searchConfig,
      displayConfig,
      collectionFilter,
      queryVersion,
    });

    const elapsedMs = performance.now() - startMs;

    // Score each result against the gold query
    const goldFlags: boolean[] = [];
    const topResults: QueryResultDetail['topResults'] = [];

    for (const sr of searchResults) {
      const content = fetchResultContent(sr);
      const goldCheck = isGoldResult(query, sr.title, content);
      goldFlags.push(goldCheck.isGold);

      topResults.push({
        id: sr.id,
        entityType: sr.entityType,
        score: sr.score,
        isGold: goldCheck.isGold,
        ...(goldCheck.matchedGroup !== undefined
          ? { matchedKeywordGroup: goldCheck.matchedGroup }
          : {}),
      });
    }

    // goldCount: if expectedCount is set, use it; otherwise count of gold hits
    const goldCount = query.expectedCount ?? goldFlags.filter(Boolean).length;

    // Per-query recall at each K
    const recallAtValues: Record<number, number> = {};
    for (const k of K_VALUES) {
      recallAtValues[k] = recallAtK(goldFlags, k, goldCount, query.expectedCount);
    }

    const mrrValue = mrr(goldFlags);

    scoredResults.push({
      queryId: query.id,
      query: query.query,
      tags: query.tags ?? [],
      retrievalTimeMs: elapsedMs,
      goldFlags,
      goldCount,
      expectedCount: query.expectedCount,
    });

    details.push({
      queryId: query.id,
      query: query.query,
      tags: query.tags ?? [],
      retrievalTimeMs: elapsedMs,
      recallAt: recallAtValues,
      mrr: mrrValue,
      topResults,
    });
  }

  const scoreboard = computeScoreboard(configName, scoredResults);

  // Optionally save results
  let savedPath: string | undefined;
  if (resultsDir !== undefined) {
    const evalRunResult: EvalRunResult = {
      id: `eval-${Date.now()}`,
      configName,
      timestamp: new Date().toISOString(),
      queryFile: queryFile ?? 'inline',
      searchConfig: searchConfig as unknown as Record<string, unknown>,
      results: details,
      scoreboard,
    };
    savedPath = saveResult(evalRunResult, resultsDir);
  }

  return {
    scoreboard,
    details,
    ...(savedPath !== undefined ? { savedPath } : {}),
  };
}
