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
