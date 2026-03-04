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
