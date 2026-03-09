// src/eval/scorer.ts

export interface ScoredQueryResult {
  queryId: string;
  query: string;
  tags: string[];
  retrievalTimeMs: number;
  goldFlags: boolean[]; // isGold for each result in ranked order
  goldCount: number; // Total gold results (denominator for recall)
  expectedCount?: number; // Override denominator if set on query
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

export const K_VALUES = [1, 3, 5, 10] as const;
export type KValue = (typeof K_VALUES)[number];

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
    for (const tag of q.tags) {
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
